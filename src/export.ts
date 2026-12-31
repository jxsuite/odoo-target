/** A built Jx site, as the files of an installable Odoo module. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isString } from "@jxsuite/schema/guards";
import type { JxDocument } from "@jxsuite/schema/types";
import { AssetStore } from "./assets.ts";
import type { OdooConfig, Series } from "./config.ts";
import {
  block,
  componentOf,
  convertNodes,
  extract,
  isLive,
  snippetName,
  usesPageState,
} from "./content.ts";
import type { ContentContext, JsonValue } from "./content.ts";
import { classesOf, el, isBlank, isEl, parsePage, textOf, walk, withClasses } from "./html.ts";
import type { El, Node } from "./html.ts";
import { buildIslands } from "./islands.ts";
import { readLayouts, splitPage } from "./layout.ts";
import type { Level, Split } from "./layout.ts";
import { LEDGER_FILE, readLedger, retired } from "./ledger.ts";
import type { Ledger } from "./ledger.ts";
import { Names, hash, label, snake } from "./names.ts";
import { Project, shapeOf } from "./project.ts";
import type { ProjectConfig } from "./project.ts";
import {
  asset,
  call,
  manifest,
  models,
  record,
  syncRecords,
  t,
  template,
  xmlFile,
  xpath,
} from "./records.ts";
import { BLOCK, CHROME, FRAME, MAIN, SHELL, StyleBook, WRAP } from "./styles.ts";
import type { Sheet } from "./styles.ts";
import { colorPalette } from "./tokens.ts";
import { allXml, tidy } from "./xml.ts";

export interface ExportedModule {
  module: string;
  series: Series;
  version: string;
  files: Map<string, string | Uint8Array>;
}

export interface ExportResult {
  modules: ExportedModule[];
  warnings: string[];
  /** Every class this export emits, for the ledger. */
  classes: ReadonlyMap<string, string[]>;
  ledger: Ledger;
}

export interface ExportInput {
  root: string;
  projectConfig: ProjectConfig;
  odoo: OdooConfig;
  /** The release to number the module with; the ledger's own when left out. */
  release?: number;
}

/**
 * A live component's props with the page's own address taken out, which `jxPath` names for the
 * component to fill in from the page it is on. The value says whether it ends in a slash.
 */
function pathProps(json: string, url: string): string {
  const own: [string, JsonValue][] = [];
  const paths: [string, boolean][] = [];
  for (const [name, value] of Object.entries(JSON.parse(json) as Record<string, JsonValue>)) {
    if (value === url || value === `${url}/`) {
      paths.push([name, value.endsWith("/")]);
    } else {
      own.push([name, value]);
    }
  }
  return paths.length === 0
    ? json
    : JSON.stringify({ ...Object.fromEntries(own), jxPath: Object.fromEntries(paths) });
}

/** Route patterns: `*` is one segment, `**` any number. */
export function matchesRoute(url: string, pattern: string): boolean {
  const source = pattern
    .replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`)
    .replaceAll("**", "\u0000")
    .replaceAll("*", "[^/]*")
    .replaceAll("\u0000", ".*");
  return new RegExp(`^${source}/?$`, "u").test(url);
}

interface PageParts {
  url: string;
  title: string;
  description: string;
  split: Split;
  bodyAttrs: Record<string, string>;
  /** Set only on a site with pages in several languages, or written right to left. */
  language: { lang?: string; dir?: string };
  context: ContentContext;
  head: El[];
  scripts: El[];
}

/** One zone of a layout: what stands before or after the page at one level of it. */
interface Zone {
  id: string;
  nodes: Node[];
  position: "before" | "after";
  level: number;
}

interface LayoutGroup {
  name: string;
  pages: PageParts[];
}

const STOCK_DESCRIPTION = "This is the homepage of the website";
const HEAD_SCRIPT = /^(?:|module|text\/javascript|application\/(?:javascript|ld\+json))$/iu;

export function exportOdooModules(input: ExportInput): ExportResult {
  const { odoo, projectConfig, root } = input;
  const project = new Project(root, projectConfig);
  const warnings = new Set<string>();
  const warn = (message: string) => {
    warnings.add(message);
  };
  const { module } = odoo;

  const built = project
    .pages()
    .filter(
      ({ url }) =>
        (odoo.pages.include.length === 0 ||
          odoo.pages.include.some((pattern) => matchesRoute(url, pattern))) &&
        !odoo.pages.exclude.some((pattern) => matchesRoute(url, pattern)),
    );
  if (built.length === 0) {
    throw new Error(`${project.dist} holds no pages to export: run "jx build" first`);
  }

  const components = new Map<string, JxDocument>();
  const read = project.documents("components");
  for (const problem of read.problems) {
    warn(`could not read ${problem}`);
  }
  for (const doc of read.docs.values()) {
    if (isString(doc.tagName) && doc.tagName.includes("-")) {
      components.set(doc.tagName, doc);
    }
  }
  const { docs: layoutDocs, problems } = project.documents("layouts");
  for (const problem of problems) {
    warn(`could not read ${problem}`);
  }
  const layouts = readLayouts(layoutDocs, projectConfig.defaults?.layout);

  /* What is live is the build's to say: it alone resolved every instance's props. */
  const live = new Set<string>();
  const shapes = new Map([...components].map(([tag, doc]) => [tag, shapeOf(doc)]));
  const parsed = built.map((page) => ({ ...page, ...parsePage(page.html) }));
  for (const { body } of parsed) {
    walk(body.children, (node) => {
      if (isLive(node) && project.served(`/components/${node.tag}.js`) !== null) {
        live.add(node.tag);
      }
      /* A component from a package has no source here, only the styles it was built with. */
      if (node.tag.includes("-") && !shapes.has(node.tag)) {
        shapes.set(node.tag, "x");
      }
    });
  }

  const assets = new AssetStore(project, module, new Set(built.map(({ url }) => url)));
  const styles = new StyleBook({
    rewriteUrl: (url, base) => assets.file(url, base),
    shapes,
  });

  const jsFiles = new Map<string, string>();
  const inlineScript = (node: El): El => {
    const code = textOf(node.children);
    const type = node.attrs.type ?? "";
    if (type.toLowerCase() === "application/ld+json") {
      /* Escapes JSON reads back unchanged, so no layer between here and the page can matter. */
      const safe = code
        .replaceAll("&", String.raw`\u0026`)
        .replaceAll("<", String.raw`\u003c`)
        .replaceAll(">", String.raw`\u003e`);
      return el("script", node.attrs, [safe]);
    }
    const path = `static/src/js/inline_${hash(code)}.js`;
    jsFiles.set(path, code);
    return el("script", { ...node.attrs, src: `/${module}/${path}` }, []);
  };

  const languages = Map.groupBy(parsed, ({ html }) => html.attrs.lang ?? "");
  const [mainLanguage = ""] = [...languages.keys()].toSorted(
    (a, b) => languages.get(b)!.length - languages.get(a)!.length,
  );
  const languageOf = ({ attrs }: El): PageParts["language"] => ({
    ...(languages.size > 1 && attrs.lang ? { lang: attrs.lang } : {}),
    ...(attrs.dir && attrs.dir !== "ltr" ? { dir: attrs.dir } : {}),
  });
  for (const language of languages.keys()) {
    const code = language.split("-")[0]!;
    const under = built.filter(({ url }) => url === `/${code}` || url.startsWith(`/${code}/`));
    if (code !== "" && under.length > 0) {
      warn(
        `/${code}: Odoo reads this as a language, so while a website has that language its ${under.length} pages here cannot be opened`,
      );
    }
  }

  const pages: PageParts[] = parsed.map(({ body, head, html, url }) => {
    const taken: El[] = [];
    body.children = extract(body.children, taken);
    const parts = [...head.children.filter((node) => isEl(node)), ...taken];
    const sheets: Sheet[] = [];
    const kept: El[] = [];
    const scripts: El[] = [];
    for (const node of parts) {
      const inHead = head.children.includes(node);
      if (node.tag === "meta" && node.attrs["http-equiv"]?.toLowerCase() === "refresh") {
        const [wait = "0", target = ""] = (node.attrs.content ?? "").split(/;\s*url\s*=\s*/iu);
        kept.push(
          el("meta", {
            content: `${wait};url=${assets.link(target, url)}`,
            "http-equiv": "refresh",
          }),
        );
      } else if (node.tag === "style") {
        sheets.push({ base: url, css: textOf(node.children) });
      } else if (node.tag === "link" && /\bstylesheet\b/iu.test(node.attrs.rel ?? "")) {
        const href = node.attrs.href ?? "";
        const at = new URL(href, `https://site.invalid${url === "/" ? "/" : `${url}/`}`);
        const css = at.host === "site.invalid" ? project.text(at.pathname) : null;
        if (css !== null) {
          sheets.push({ base: at.pathname.replace(/\/[^/]*$/u, "") || "/", css });
        } else if (at.host === "site.invalid") {
          warn(`${url}: the stylesheet ${href} is not in the build`);
        } else {
          kept.push(el("link", node.attrs));
        }
      } else if (
        node.tag === "link" &&
        /\b(?:preconnect|dns-prefetch)\b/iu.test(node.attrs.rel ?? "")
      ) {
        kept.push(el("link", node.attrs));
      } else if (node.tag === "script" && HEAD_SCRIPT.test(node.attrs.type ?? "")) {
        const { src } = node.attrs;
        const own = src?.replace(/^\.?\//u, "");
        if (own === undefined) {
          (inHead ? kept : scripts).push(inlineScript(node));
        } else if (own === "app.js" || own.startsWith("components/")) {
          /* The build's own runtime: islands replace it. */
        } else {
          const attrs = { ...node.attrs, src: assets.file(src!, url) };
          (inHead ? kept : scripts).push(el("script", attrs));
        }
      }
    }
    const classes = styles.addPage(sheets);
    if (usesPageState(body.children)) {
      warn(
        `${url}: this page has state of its own, which Odoo pages cannot run. Move that part into a component`,
      );
    }
    const context: ContentContext = { assets, classes, islands: live, module, styles, url, warn };
    const description = head.children.find(
      (node) => isEl(node) && node.tag === "meta" && node.attrs.name === "description",
    ) as El | undefined;
    const title = head.children.find((node) => isEl(node) && node.tag === "title") as
      | El
      | undefined;
    return {
      bodyAttrs: body.attrs,
      context,
      language: languageOf(html),
      description: description?.attrs.content?.trim() ?? "",
      head: kept,
      scripts,
      split: splitPage(body, layouts),
      title: title ? textOf(title.children).trim() : "",
      url,
    };
  });

  const ids = new Names();
  const kinds = models(odoo.mode === "theme");
  type Write = (series: Series) => string;
  const xml: Record<"layout" | "zones" | "pages" | "records" | "snippets", Write[]> = {
    layout: [],
    pages: [],
    records: [],
    snippets: [],
    zones: [],
  };
  /** Every record's own name, which is how an import tells what this version no longer has. */
  const known: string[] = [];
  const add = (part: keyof typeof xml, id: string, text: string | Write) => {
    known.push(id);
    xml[part].push(typeof text === "string" ? () => text : text);
  };

  /* ── Layouts ─────────────────────────────────────────────────────────────────────────────── */

  const groups = new Map<string, LayoutGroup>();
  for (const page of pages) {
    const chain = page.split.levels.map(({ element }) => element.tag).join(">");
    const name = page.split.layout ?? (chain === "" ? "bare" : "page");
    /* A header is written in one language, so each language has a layout of its own. */
    const { lang = mainLanguage } = page.language;
    const suffix = lang === mainLanguage ? "" : `_${snake(lang)}`;
    const key = `${name}|${chain}${suffix}`;
    const group = groups.get(key) ?? {
      name: ids.of(`layout:${key}`, `layout_${snake(name)}${suffix}`),
      pages: [],
    };
    group.pages.push(page);
    groups.set(key, group);
  }

  const quietChrome = (nodes: Node[], context: ContentContext, url: string): Node[] => {
    const out = tidy(convertNodes(nodes, context));
    /* Which link is the current page differs by page, and one header serves them all. */
    walk(out, (node) => {
      delete node.attrs["aria-current"];
      if (node.tag === "owl-component") {
        node.attrs.props = pathProps(node.attrs.props ?? "{}", url);
      }
    });
    return out;
  };
  /** What tells one header from another: not what its live components happened to show. */
  const zoneKey = ({ id, nodes }: Zone): string => {
    const bare = (node: Node): Node =>
      isEl(node)
        ? { ...node, children: node.tag === "owl-component" ? [] : node.children.map(bare) }
        : node;
    return id + allXml(nodes.map(bare));
  };
  const zonesOf = (page: PageParts, name: string): Zone[] => {
    const count = { after: 0, before: 0 };
    return page.split.levels.flatMap((level: Level, index) =>
      (["before", "after"] as const).flatMap((position): Zone[] => {
        const nodes = quietChrome(level[position], page.context, page.url);
        if (nodes.every((node) => isBlank(node))) {
          return [];
        }
        count[position] += 1;
        const part = position === "before" ? "header" : "footer";
        const suffix = count[position] === 1 ? "" : `_${count[position]}`;
        const id = `oe_structure_jx_${name.replace(/^layout_/u, "")}_${part}${suffix}`;
        return [{ id, level: index, nodes, position }];
      }),
    );
  };

  let siteChrome: Zone[] = [];
  const headerLinks: { name: string; url: string }[] = [];
  for (const { name, pages: members } of groups.values()) {
    /* The header most of the pages share is the layout's: a page cannot bring its own. */
    const variants = new Map<string, { zones: Zone[]; urls: string[]; page: PageParts }>();
    for (const page of members) {
      const zones = zonesOf(page, name);
      const key = zones.map(zoneKey).join("\n");
      const variant = variants.get(key) ?? { page, urls: [], zones };
      variant.urls.push(page.url);
      variants.set(key, variant);
    }
    const [main, ...others] = [...variants.values()].toSorted(
      (a, b) => b.urls.length - a.urls.length,
    );
    for (const { urls } of others) {
      warn(
        `${urls.join(", ")}: the header or footer differs from the rest of the site's and will match it in Odoo`,
      );
    }
    const { page, zones } = main!;
    if (members.some(({ url }) => url === "/") || siteChrome.length === 0) {
      siteChrome = zones;
    }
    for (const { id, nodes } of zones) {
      /* The zone's id is part of the view's own key on purpose. Odoo saves an edited zone as a new
			   view otherwise, under the theme's prefix, and the theme's next update deletes that view. */
      add(
        "zones",
        id,
        template(id, label(id.replace("oe_structure_jx_", "")), [
          el("div", { class: `oe_structure jx_zone ${BLOCK}`, id }, nodes),
        ]),
      );
    }
    const { levels } = page.split;
    const nest = (index: number): Node[] => {
      const level = levels[index];
      if (level === undefined) {
        return [t({ "t-out": "0" })];
      }
      const calls = (position: Zone["position"]) =>
        zones
          .filter((zone) => zone.level === index && zone.position === position)
          .map(({ id }) => t({ "t-call": `${module}.${id}` }));
      const inside = [...calls("before"), ...nest(index + 1), ...calls("after")];
      /* The slot's own parent is the page's `#wrap`, so that its styles land on what is edited. */
      if (index === levels.length - 1 && !holdsMore(level)) {
        return inside;
      }
      const [shellOf] = wrapperOf(level.element, page.context);
      return [{ ...shellOf!, attrs: withClasses(shellOf!.attrs, FRAME), children: inside }];
    };
    const body = convertNodes([el("div", page.bodyAttrs)], page.context)[0] as El;
    const shell = el("div", { ...withClasses(body.attrs, SHELL), ...page.language }, nest(0));
    add("layout", name, (series) =>
      template(name, `${odoo.name}: ${name.replace("layout_", "")} layout`, [
        call(
          series,
          "website.layout",
          {
            head: "head",
            no_footer: "True",
            no_header: "True",
            seo_object: "seo_object",
            title: "title",
          },
          [shell],
        ),
      ]),
    );
    if (headerLinks.length === 0) {
      walk(
        zones.filter((zone) => zone.position === "before").flatMap((zone) => zone.nodes),
        (node) => {
          const text = textOf(node.children).trim();
          const target = node.attrs.href ?? "";
          const listed = headerLinks.some(({ url }) => url === target);
          const ours = built.some(({ url }) => url === target);
          if (node.tag === "a" && text !== "" && ours && !listed) {
            headerLinks.push({ name: text, url: target });
          }
        },
      );
    }
  }

  /* What every page loads is the site's, and Odoo's own pages show the site's header too. */
  const headKeys = pages.map((page) => new Set(page.head.map((node) => allXml([node]))));
  const shared = (node: El) => headKeys.every((keys) => keys.has(allXml([node])));
  const siteHead = pages[0]!.head.filter((node) => shared(node));
  if (siteHead.length > 0) {
    add(
      "layout",
      "site_head",
      template(
        "site_head",
        `${odoo.name}: head`,
        [xpath("//head", "inside", siteHead)],
        "website.layout",
      ),
    );
  }
  if (odoo.chrome && siteChrome.length > 0) {
    const part = (position: Zone["position"], switchName: string, seen: string) => [
      t({ "t-set": seen, "t-value": `not ${switchName}` }),
      t({ "t-set": switchName, "t-value": "True" }),
      el(
        "div",
        { class: CHROME, "t-if": seen },
        siteChrome
          .filter((zone) => zone.position === position)
          .map(({ id }) => t({ "t-call": `${module}.${id}` })),
      ),
    ];
    const has = (position: Zone["position"]) =>
      siteChrome.some((zone) => zone.position === position);
    add(
      "layout",
      "site_chrome",
      template(
        "site_chrome",
        `${odoo.name}: header and footer on other pages`,
        [
          ...(has("before")
            ? [xpath("//header[@id='top']", "before", part("before", "no_header", "jx_header"))]
            : []),
          ...(has("after")
            ? [xpath("//footer[@id='bottom']", "before", part("after", "no_footer", "jx_footer"))]
            : []),
        ],
        "website.layout",
      ),
    );
  }

  /* ── Pages ───────────────────────────────────────────────────────────────────────────────── */

  const examples = new Map<string, El>();
  const layoutOf = new Map(
    [...groups.values()].flatMap(({ name, pages: members }) =>
      members.map((page) => [page, name] as const),
    ),
  );
  for (const page of pages) {
    const home = page.url === "/";
    const id = ids.of(`page:${page.url}`, `page_${home ? "home" : snake(page.url)}`);
    const holder = page.split.levels.at(-1)?.element;
    const last = page.split.levels.at(-1);
    /* An element that also holds the header is the layout's, and leaves the page nothing to show. */
    const [wrapper] =
      holder && !holdsMore(last!)
        ? wrapperOf(holder, page.context)
        : [el("div", holder ? { class: WRAP } : {})];
    const children = tidy(convertNodes(page.split.content, page.context)).filter(
      (node) => !isBlank(node),
    );
    const blocks = children.map((node) => block(node, module));
    for (const node of children) {
      const component = isEl(node) ? componentOf(node, module) : null;
      if (component !== null && !examples.has(component)) {
        examples.set(component, node as El);
      }
    }
    const own = page.head.filter((node) => !shared(node));
    /* What somebody writes in Odoo's own SEO dialog wins. The home page starts out described there
		   already, by a sentence nobody wrote. */
    const undescribed = `not main_object or not main_object.website_meta_description${home ? ` or main_object.website_meta_description == '${STOCK_DESCRIPTION}'` : ""}`;
    const head: Node[] = [
      ...(page.description
        ? [
            el("meta", {
              "t-if": undescribed,
              name: "description",
              content: page.description,
            }),
          ]
        : []),
      ...own,
    ];
    const wrap = el(
      "div",
      {
        id: "wrap",
        ...withClasses({
          ...wrapper!.attrs,
          class: `oe_structure oe_empty ${FRAME} ${wrapper!.attrs.class ?? ""}`,
        }),
      },
      blocks,
    );
    const layout = `${module}.${layoutOf.get(page)!}`;
    const content = (series: Series): Node[] => [
      ...(page.title
        ? [
            t(
              { "t-if": "not main_object or not main_object.website_meta_title", "t-set": "title" },
              [page.title],
            ),
          ]
        : []),
      ...(head.length > 0 ? [t({ "t-set": "head" }, head)] : []),
      /* Odoo looks up a page's SEO settings only when it is left to make up the title itself. */
      t({
        "t-set": "seo_object",
        "t-value":
          page.description && home ? `not (${undescribed}) and main_object` : "main_object",
      }),
      call(series, layout, { head: "head", seo_object: "seo_object", title: "title" }, [
        wrap,
        ...page.scripts,
      ]),
    ];
    const name = home ? "Home" : label(page.url.split("/").at(-1)!);
    if (home) {
      /* Every website has a page at `/` already, and Odoo would go on serving that one, so the home
			   page extends it. Its content is a view of its own: inside a replacement Odoo reads an
			   element that says just "$0" as "the original goes here", and "$0" is also a price. */
      const from = xpath("//t[@t-call='website.layout']", "replace", [
        t({ "t-call": `${module}.${id}_content` }),
      ]);
      add("pages", `${id}_content`, (series) =>
        template(`${id}_content`, `${name} content`, content(series)),
      );
      add("pages", id, template(id, name, [from], "website.homepage"));
      continue;
    }
    add("pages", id, (series) => template(id, name, content(series)));
    const pageId = `${id}_page`;
    add(
      "pages",
      pageId,
      record(pageId, kinds.page, { url: page.url, is_published: true, view_id: { ref: id } }),
    );
  }

  if (odoo.menu) {
    for (const [index, link] of headerLinks.entries()) {
      const id = ids.of(`menu:${link.url}`, `menu_${link.url === "/" ? "home" : snake(link.url)}`);
      add(
        "records",
        id,
        record(id, kinds.menu, {
          name: link.name,
          url: link.url,
          sequence: 10 * (index + 1),
          ...(odoo.mode === "module" ? { parent_id: { ref: "website.main_menu" } } : {}),
        }),
      );
    }
  }

  /* ── The builder's palette ───────────────────────────────────────────────────────────────── */

  if (odoo.snippets && examples.size > 0) {
    const group = snake(module);
    const cover = `/${module}/static/description/icon.png`;
    const entries: Node[] = [];
    for (const [component, node] of [...examples].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
      const name = snippetName(component);
      const { attrs, children } = block(node, module) as El;
      const { "data-snippet": _snippet, "data-name": _name, ...rest } = attrs;
      add("snippets", name, template(name, label(component), [el("section", rest, children)]));
      entries.push(
        t({
          "t-snippet": `${module}.${name}`,
          string: label(component),
          group,
          "t-thumbnail": cover,
        }),
      );
    }
    add(
      "snippets",
      "snippets",
      template(
        "snippets",
        `${odoo.name}: blocks`,
        [
          xpath("//t[@id='installed_snippets_hook']", "before", [
            t({
              "snippet-group": group,
              "t-snippet": "website.s_snippet_group",
              string: odoo.name,
              "t-thumbnail": cover,
            }),
          ]),
          xpath("//snippets[@id='snippet_structure']", "inside", entries),
        ],
        "website.snippets",
      ),
    );
  }

  for (const path of assets.missing) {
    warn(`${path} is linked to and is not in the site`);
  }

  /* ── Files ───────────────────────────────────────────────────────────────────────────────── */

  const ledgerPath = join(root, LEDGER_FILE);
  const ledger = readLedger(existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : null);
  const release = input.release ?? ledger.release;
  const css = styles.text(retired(ledger, styles.classes()));
  const palette = odoo.tokens.enabled
    ? colorPalette(module, projectConfig.style, odoo.tokens.colors)
    : null;

  const modules = odoo.series.map((series): ExportedModule => {
    const files = new Map<string, string | Uint8Array>();
    const seriesKnown = [...known];
    const assetRecords: string[] = [];
    const addAsset = (id: string, bundle: string, path: string) => {
      seriesKnown.push(id);
      /* With its leading slash: a file of an imported zip is found by exactly this address. */
      assetRecords.push(asset(id, bundle, `/${module}/${path}`));
    };
    files.set("static/src/css/site.css", css);
    if (palette !== null) {
      files.set("static/src/scss/primary_variables.scss", palette);
      addAsset(
        "asset_primary_variables",
        "web._assets_primary_variables",
        "static/src/scss/primary_variables.scss",
      );
    }
    addAsset("asset_site", "web.assets_frontend", "static/src/css/site.css");
    const islands = buildIslands({
      assets,
      components,
      live,
      mode: odoo.islands,
      module,
      project,
      series,
      styles,
      warn,
    });
    for (const [path, content] of islands.files) {
      files.set(path, content);
    }
    for (const [index, path] of islands.assets.entries()) {
      addAsset(
        `asset_island_${index}_${snake(path.split("/").at(-1)!)}`,
        "web.assets_frontend",
        path,
      );
    }
    for (const [path, bytes] of [...assets.files, ...jsFiles]) {
      files.set(path, bytes);
    }
    files.set("static/description/icon.png", iconOf(root));

    const attachments = [...assets.attachments.values()].map(({ id, name, url }) => {
      seriesKnown.push(id);
      return record(id, kinds.attachment, {
        name,
        key: `${module}.${id}`,
        url,
        ...(odoo.mode === "module" ? { public: true, type: "url" } : {}),
      });
    });
    const written = (part: keyof typeof xml) => xml[part].map((write) => write(series));
    const data: [string, string[]][] = [
      ["data/assets.xml", assetRecords],
      ["data/images.xml", attachments],
      ["views/zones.xml", written("zones")],
      ["views/layout.xml", written("layout")],
      ["views/pages.xml", written("pages")],
      ["data/records.xml", written("records")],
      ["views/snippets.xml", written("snippets")],
    ];
    const present = data.filter(([, records]) => records.length > 0);
    for (const [path, records] of present) {
      files.set(path, xmlFile(records));
    }
    files.set("data/sync.xml", syncRecords(module, odoo.mode === "theme", seriesKnown));
    files.set("__init__.py", "");
    files.set(
      "__manifest__.py",
      manifest(
        odoo,
        series,
        release,
        [...present.map(([path]) => path), "data/sync.xml"],
        ["static/description/icon.png"],
      ),
    );
    return { files, module, series, version: `${series}.${odoo.version}.${release}` };
  });

  return { classes: styles.classes(), ledger, modules, warnings: [...warnings] };
}

/** Whether the layout puts anything beside the page in this element. */
function holdsMore({ after, before }: Level): boolean {
  return [...before, ...after].some((node) => !isBlank(node));
}

/** An element of the layout by itself, as Odoo's page can hold it: with no second `<main>`. */
function wrapperOf(element: El, context: ContentContext): El[] {
  const [shell] = convertNodes([{ ...element, children: [] }], context) as El[];
  return shell!.tag === "main"
    ? [el("div", withClasses(shell!.attrs, MAIN))]
    : [{ ...shell!, attrs: { ...shell!.attrs, class: classesOf(shell!).join(" ") } }];
}

/** The project's own icon when it has a PNG one; a plain tile otherwise. */
function iconOf(root: string): Uint8Array {
  for (const path of ["public/odoo-icon.png", "public/icon.png", "public/apple-touch-icon.png"]) {
    const at = join(root, path);
    if (existsSync(at)) {
      return readFileSync(at);
    }
  }
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==",
    "base64",
  );
}
