/**
 * The site's stylesheets, gathered from every built page into the one sheet an Odoo bundle holds.
 *
 * The compiler names a styled element by its position (`.jx-4`, `.pv-hero-2`). That is right for a
 * build that ships every page and its styles together, and wrong here: once somebody has edited a
 * page in Odoo, Odoo keeps that page's markup and still takes the new stylesheet, so a class has to
 * go on meaning what it meant when the page was saved. Hence two rules:
 *
 * - An element of a component is named by the component, a hash of its _structure_ and its position.
 *   Restyling a component keeps its names, so the change reaches pages people have edited.
 *   Restructuring it mints new ones, so old markup is never styled as some other element.
 * - An element of a page is named by a hash of its own rules, since nothing else identifies it.
 *
 * Names no export emits any more are what `ledger.ts` keeps alive.
 */
import { parse } from "postcss";
import type { AtRule, ChildNode, Rule } from "postcss";
import { hash } from "./names.ts";

/** The element that stands in for the site's `body`, around a whole Jx page. */
export const SHELL = "jx_shell";
/** The same around the site's header and footer where Odoo's own pages show them. */
export const CHROME = "jx_chrome";
/** Markup that came from Jx, as opposed to a block somebody dropped beside it. */
export const BLOCK = "jxo";

const PAGE_CLASS = /\.(jxs?-\d+)(?![\w-])/gu;
/** At-rules that hold rules, so each inner rule can stand under a copy of its own. */
const GROUPING = new Set(["media", "supports", "container", "layer", "scope", "starting-style"]);

/** One rule with the conditions around it, or one at-rule that stands alone. */
interface Unit {
  wrappers: string[];
  rule: Rule | null;
  text: string;
}

function units(nodes: ChildNode[], wrappers: string[] = []): Unit[] {
  return nodes.flatMap((node): Unit[] => {
    if (node.type === "rule") {
      return [{ rule: node, text: node.toString(), wrappers }];
    }
    if (node.type !== "atrule") {
      return [];
    }
    const at: AtRule = node;
    if (GROUPING.has(at.name) && at.nodes) {
      return units(at.nodes, [...wrappers, `@${at.name} ${at.params}`.trim()]);
    }
    /* The bundle is UTF-8 already and holds many sheets, where a second @charset is an error. */
    return at.name === "charset" ? [] : [{ rule: null, text: at.toString(), wrappers }];
  });
}

/**
 * Odoo positions every child of a `<section>` with a rule that outranks a single class, so a site's
 * own `position` would lose there. It is said once more with the weight to win.
 */
const HEAVIER = ":not(.jx_.jx_)";

function withPosition(rule: Rule): string {
  const text = rule.toString();
  const own = rule.nodes.filter((node) => node.type === "decl" && node.prop === "position");
  const last = own.at(-1);
  if (last === undefined) {
    return text;
  }
  const selector = rule.selectors
    .map((part) => part.replace(/(?=::[\w-]+(?:\([^)]*\))?$|$)/u, HEAVIER))
    .join(", ");
  return `${text}\n${selector} { ${last.toString()} }`;
}

function wrap(wrappers: string[], text: string): string {
  return wrappers.reduceRight((inner, wrapper) => `${wrapper} { ${inner} }`, text);
}

/** An element of the site's layout around the page, which may hold blocks that are not Jx's. */
export const FRAME = "jx_frame";
/** The page inside a layout element that also holds the header: its children are that element's. */
export const WRAP = "jx_wrap";
/** Odoo's layout already has the page's one `<main>`, so the site's is a `div` of this class. */
export const MAIN = "jx_main";

function mainSelector(selector: string): string {
  return selector.replaceAll(/(?<![\w.#:-])main(?![\w-])/gu, `.${MAIN}`);
}

const OURS = `:is(.${SHELL}, .${CHROME})`;
const OURS_LIGHT = `:where(.${SHELL}, .${CHROME})`;
/** What can follow a tag in one compound selector: attributes, classes, ids and pseudo-classes. */
const QUALIFIERS = String.raw`(?:\[[^\]]*\]|::?[\w-]+(?:\([^()]*\))?|[.#][\w-]+)`;
const ROOT = new RegExp(`^(?::root|html)(?![\\w-])(${QUALIFIERS}*)\\s*>?\\s*(.*)$`, "su");
const BODY = /^body(?![\w-])/u;
const LANGUAGE = /\[(?:lang|dir)\b[^\]]*\]|:(?:lang|dir)\([^()]*\)/gu;
const LANGUAGE_FIRST = new RegExp(`^(?:\\*)?((?:${LANGUAGE.source})+)(?=\\s)`, "u");

/**
 * The page's language and direction are on the site's own outermost element, since the `<html>` of
 * an Odoo page says what language Odoo is in. Rules that ask for them are pointed there.
 */
function languageSelector(selector: string): string {
  const [, qualifiers = "", rest = ""] = ROOT.exec(selector) ?? [];
  const language = qualifiers.match(LANGUAGE)?.join("");
  if (language !== undefined) {
    const others = qualifiers.replaceAll(LANGUAGE, "");
    const inside = rest.replace(BODY, "");
    const gap = inside === "" || inside !== rest ? "" : " ";
    return `${others === "" ? "" : `html${others} `}${OURS}${language}${gap}${inside}`;
  }
  return selector.replace(LANGUAGE_FIRST, `${OURS}$1`);
}

/**
 * Hold a site-wide selector to the parts of an Odoo page that are the site's. In a Jx build `h1`
 * means every heading there is; in Odoo it would also mean the shop, the portal and the editor.
 */
export function scopeSelector(selector: string): string {
  const text = languageSelector(mainSelector(selector.trim()));
  if (text.includes(OURS)) {
    return text;
  }
  const root = ROOT.exec(text);
  if (root !== null) {
    const [, qualifiers = "", rest = ""] = root;
    if (rest === "") {
      return text;
    }
    const start = qualifiers === "" ? "" : `html${qualifiers} `;
    return start + (BODY.test(rest) ? rest.replace(BODY, OURS) : `${OURS} ${rest}`);
  }
  if (BODY.test(text)) {
    return text.replace(BODY, OURS);
  }
  /* `:where` adds no weight, so a rule for `h1` still outranks Bootstrap's by order alone and
     still loses to any class the website builder puts on the element. */
  return `${OURS_LIGHT} ${text}`;
}

const INHERITED =
  /^(?:font(?!-size)|line-height|letter-spacing|word-spacing|color|text-align|text-transform|text-wrap|hyphens|quotes|direction|background)/u;

/**
 * What a rule for `<html>` passes down. Odoo's own elements stand between that and the site's and
 * set fonts of their own, so the site's outermost element is given it again. The size is given as
 * `1rem`: a percentage would count twice. It is only given for a site that sets one, since any
 * length makes a browser show `code` and `pre` larger than the 13px it has for them by default.
 */
function passedDown(rule: Rule): string | null {
  const selectors = rule.selectors.filter((part) => ROOT.exec(part.trim())?.[2] === "");
  const passed = rule.nodes.filter((node) => node.type === "decl" && INHERITED.test(node.prop));
  const sized = rule.nodes.some(
    (node) => node.type === "decl" && /^font(?:-size)?$/u.test(node.prop),
  );
  if (selectors.length === 0 || (passed.length === 0 && !sized)) {
    return null;
  }
  const body = [...passed.map((node) => node.toString()), ...(sized ? ["font-size: 1rem"] : [])];
  return `${selectors.map((part) => `${part} ${OURS_LIGHT}`).join(", ")} { ${body.join("; ")} }`;
}

export interface StyleInput {
  /** Component tag to a hash of its structure. */
  shapes: ReadonlyMap<string, string>;
  /** Where a `url()` in a sheet served from the folder `base` points once it is in the module. */
  rewriteUrl: (url: string, base: string) => string;
}

export interface Sheet {
  css: string;
  /** The folder relative URLs in it start from. */
  base: string;
}

export function rewriteCssUrls(css: string, rewrite: (url: string) => string): string {
  return css.replaceAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gu,
    (whole, double?: string, single?: string, bare?: string) => {
      const url = double ?? single ?? bare ?? "";
      const next = rewrite(url);
      return next === url ? whole : `url("${next.replaceAll('"', "%22")}")`;
    },
  );
}

export class StyleBook {
  readonly #input: StyleInput;
  readonly #componentClass: RegExp | null;
  readonly #componentTag: RegExp | null;
  readonly #site = new Set<string>();
  readonly #components = new Set<string>();
  /** Class to the rules it carries, which is what the ledger compares and keeps. */
  readonly #classes = new Map<string, string[]>();

  constructor(input: StyleInput) {
    this.#input = input;
    const tags = [...input.shapes.keys()]
      .toSorted((a, b) => b.length - a.length)
      .map((tag) => tag.replaceAll(".", String.raw`\.`))
      .join("|");
    this.#componentClass = tags ? new RegExp(`\\.(${tags})-(\\d+)(?![\\w-])`, "gu") : null;
    this.#componentTag = tags ? new RegExp(`(?<![\\w.#-])(?:${tags})(?![\\w-])`, "u") : null;
  }

  /** The name a component's `n`th styled element keeps for as long as its structure does. */
  componentClass(tag: string, n: string | number): string {
    return `${tag}-${this.#input.shapes.get(tag) ?? "x"}-${n}`;
  }

  /** Every class name in a `class` attribute, as the exported stylesheet spells it. */
  rename(value: string, page: ReadonlyMap<string, string>): string {
    return value
      .split(/\s+/u)
      .filter(Boolean)
      .map((name) => {
        const known = page.get(name);
        if (known !== undefined) {
          return known;
        }
        const match = /^(.+)-(\d+)$/u.exec(name);
        return match && this.#input.shapes.has(match[1]!)
          ? this.componentClass(match[1]!, match[2]!)
          : name;
      })
      .join(" ");
  }

  #components_(text: string): string {
    return this.#componentClass === null
      ? text
      : text.replace(
          this.#componentClass,
          (_, tag: string, n: string) => `.${this.componentClass(tag, n)}`,
        );
  }

  #record(name: string, text: string): void {
    const rules = this.#classes.get(name) ?? [];
    if (!rules.includes(text)) {
      rules.push(text);
    }
    this.#classes.set(name, rules);
  }

  /** Take in one page's stylesheets, and answer what its own classes are now called. */
  addPage(sheets: Sheet[]): Map<string, string> {
    const own = new Map<string, string[]>();
    for (const { base, css: source } of sheets) {
      const css = rewriteCssUrls(source, (url) => this.#input.rewriteUrl(url, base));
      for (const unit of units(parse(css).nodes)) {
        this.#take(unit, own);
      }
    }
    const names = new Map<string, string>();
    for (const [name, rules] of own) {
      const next = `jx-${hash(rules.join("\n"))}`;
      names.set(name, next);
      for (const rule of rules) {
        this.#record(next, rule.replaceAll("&&", `.${next}`));
      }
    }
    return names;
  }

  #take({ rule, text, wrappers }: Unit, own: Map<string, string[]>): void {
    if (rule === null) {
      this.#site.add(wrap(wrappers, text));
      return;
    }
    rule.selectors = rule.selectors.map((part) => languageSelector(part));
    const pageClass = [...rule.selector.matchAll(PAGE_CLASS)][0]?.[1];
    if (pageClass !== undefined) {
      const selector = this.#components_(rule.selector.replaceAll(PAGE_CLASS, "&&"));
      const rules = own.get(pageClass) ?? [];
      rules.push(wrap(wrappers, withPosition(rule.clone({ selector }))));
      own.set(pageClass, rules);
      return;
    }
    const names = this.#componentClass
      ? [...rule.selector.matchAll(this.#componentClass)].map(([, tag, n]) =>
          this.componentClass(tag!, n!),
        )
      : [];
    if (names.length > 0) {
      const whole = wrap(
        wrappers,
        withPosition(rule.clone({ selector: this.#components_(rule.selector) })),
      );
      this.#record(names[0]!, whole);
      return;
    }
    if (this.#componentTag?.test(rule.selector)) {
      this.#components.add(wrap(wrappers, withPosition(rule)));
      return;
    }
    const selector = rule.selectors.map((part) => scopeSelector(part)).join(", ");
    this.#site.add(wrap(wrappers, withPosition(rule.clone({ selector }))));
    const passed = passedDown(rule);
    if (passed !== null) {
      this.#site.add(wrap(wrappers, passed));
    }
  }

  classes(): ReadonlyMap<string, string[]> {
    return this.#classes;
  }

  /** The finished sheet. `retired` holds classes only pages edited in Odoo can still name. */
  text(retired: ReadonlyMap<string, string[]> = new Map()): string {
    const section = (title: string, rules: string[]) =>
      rules.length > 0 ? [`/* ${title} */`, ...rules, ""] : [];
    return [
      "/* Generated by @jxsuite/odoo from a Jx site: change the site, not this file. */",
      "",
      ...section("Undo Bootstrap and Odoo inside Jx markup", RESET),
      ...section("Site", [...this.#site]),
      ...section("Components", [...this.#components]),
      ...section("Elements", [...this.#classes.values()].flat()),
      ...section("Kept for pages edited in Odoo", [...retired.values()].flat()),
    ].join("\n");
  }
}

/**
 * A Jx page is written against the browser's own stylesheet, and an Odoo page starts from
 * Bootstrap's. `revert` puts back what the browser had.
 *
 * The weight is the point: each rule counts as one element name, like the Bootstrap rule it undoes,
 * and comes later, so it wins; the site's own rules and every class the website builder adds count
 * for more or come later still, so they win over it. `all: revert` would be shorter and would also
 * discard `width` and `height` on images and every presentation attribute in an SVG.
 */
const TEXT_PROPERTIES = [
  "margin",
  "padding",
  "font",
  "line-height",
  "letter-spacing",
  "color",
  "text-align",
  "text-decoration",
  "text-transform",
  "background",
  "border",
  "border-radius",
  "list-style",
  "opacity",
  "cursor",
];
const TEXT_TAGS =
  "h1 h2 h3 h4 h5 h6 p a ul ol li dl dt dd blockquote figure figcaption pre code kbd samp small strong b em i mark sub sup hr address abbr label legend fieldset button input select textarea optgroup table caption thead tbody tfoot tr th td summary";
const FIELD_PARTS = [
  "color-swatch-wrapper",
  "datetime-edit-fields-wrapper",
  "datetime-edit-text",
  ...["minute", "hour", "day", "month", "year"].map((unit) => `datetime-edit-${unit}-field`),
];
const MEDIA_TAGS = "img svg video canvas iframe audio";

function reset(tags: string, properties: string[]): string {
  const selector = tags
    .split(" ")
    .map((tag) => `:where(.${BLOCK}) ${tag}`)
    .join(", ");
  return `${selector} { ${properties.map((name) => `${name}: revert`).join("; ")} }`;
}

export const RESET: string[] = [
  `${OURS_LIGHT} { font: initial; line-height: normal; letter-spacing: normal; color: CanvasText; text-align: start }`,
  `.${SHELL} { box-sizing: border-box; min-height: 100vh }`,
  `.${CHROME}, .${WRAP}, .jx_zone { display: contents }`,
  `:where(.${FRAME}, .${BLOCK}, .${BLOCK} *, .${BLOCK} *::before, .${BLOCK} *::after) { box-sizing: content-box }`,
  `:where(.${BLOCK}) :is(input, select, textarea, button, table, hr) { box-sizing: revert }`,
  reset(TEXT_TAGS, TEXT_PROPERTIES),
  reset(MEDIA_TAGS, ["vertical-align", "max-width", "border-radius"]),
  reset("iframe", ["border"]),
  reset("legend", ["float", "width"]),
  reset("textarea", ["resize"]),
  /* The parts a browser builds into a field. One it does not know would void a list of them. */
  ...FIELD_PARTS.map((part) => `:where(.${BLOCK}) ::-webkit-${part} { padding: revert }`),
  `section:where(.${BLOCK}), :where(.${BLOCK}) section { position: static }`,
  /* Not what the website builder itself puts in a section: its background shapes and overlays. */
  `:is(section.${BLOCK}, .${BLOCK} section) > :not(.stretched-link, [class^="o_"], [class*=" o_"]) { position: static }`,
  `owl-component[name], owl-component > owl-root, [data-jx-fallback] { display: contents }`,
];
