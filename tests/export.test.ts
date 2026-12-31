import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { XMLParser } from "./xml-parser.ts";
import type { ExportResult } from "../src/export.ts";
import { Odoo } from "../src/odoo.ts";
import { readProjectConfig } from "../src/project.ts";
import { buildSite, exportSite, moduleOf, removeSite, textIn } from "./site.ts";

let root = "";
let theme: ExportResult;
let plain: ExportResult;

beforeAll(() => {
  root = buildSite();
  theme = exportSite(root);
  plain = exportSite(root, { mode: "module" });
});
afterAll(() => removeSite(root));

const pages = (result: ExportResult, series: "20.0" | "18.0" = "20.0") =>
  textIn(moduleOf(result.modules, series), "views/pages.xml");

describe("a module", () => {
  test("has a manifest with the series, the version and the release", () => {
    const manifest = textIn(moduleOf(theme.modules, "18.0"), "__manifest__.py");
    expect(manifest).toMatch(/['"]version['"]: ['"]18\.0\.1\.0\.0['"]/u);
    /* A zip import ignores this key, so assets are records. */
    expect(manifest).not.toContain("assets'");
  });

  test("holds only well-formed XML", () => {
    for (const { files } of [...theme.modules, ...plain.modules]) {
      for (const [path, content] of files) {
        if (path.endsWith(".xml")) {
          expect(() => XMLParser(String(content))).not.toThrow();
        }
      }
    }
  });

  test("uses nothing Odoo has dropped", () => {
    for (const { files } of [...theme.modules, ...plain.modules]) {
      const views = [...files].filter(([path]) => path.endsWith(".xml")).join("\n");
      for (const old of ["t-esc", "t-raw", 'page="True"', "o_editable", "<openerp"]) {
        expect(views).not.toContain(old);
      }
    }
  });

  test("lists every data file it has in its manifest", () => {
    for (const module of [...theme.modules, ...plain.modules]) {
      const manifest = textIn(module, "__manifest__.py");
      for (const path of module.files.keys()) {
        if (path.endsWith(".xml") && !path.startsWith("static/")) {
          expect(manifest).toContain(path);
        }
      }
    }
  });

  test("names its assets as an imported zip stores them", () => {
    const assets = textIn(moduleOf(theme.modules, "20.0"), "data/assets.xml");
    const paths = [...assets.matchAll(/<path>(.*?)<\/path>/gu)].map(([, path]) => path!);
    const { files } = moduleOf(theme.modules, "20.0");
    expect(paths.length).toBeGreaterThan(2);
    for (const path of paths) {
      expect(path).toStartWith("/theme_fixture/");
      expect(files.has(path.replace("/theme_fixture/", ""))).toBe(true);
    }
  });
});

describe("pages", () => {
  test("extend the home page every website has, and are records otherwise", () => {
    expect(pages(theme)).toContain('id="page_home" name="Home" inherit_id="website.homepage"');
    expect(pages(theme)).toContain('id="page_about_page" model="theme.website.page"');
    expect(pages(plain)).toContain('id="page_about_page" model="website.page"');
  });

  test("keep a $0 price out of the replacement, where Odoo gives it a meaning", () => {
    const replacements = pages(theme).match(/<xpath[^>]*position="replace">.*?<\/xpath>/gsu)!;
    expect(replacements.join("")).not.toContain("$0");
    expect(pages(theme)).toContain(">$0</strong>");
  });

  test("show code as text", () => {
    expect(pages(theme)).toContain('&amp;lt;div class="x"&amp;gt; &amp;amp; &amp;lt;/div&amp;gt;');
  });

  test("give a called template its values the way each series reads them", () => {
    expect(pages(theme)).toContain('<t t-call="theme_fixture.layout_base" head="head"');
    expect(pages(theme, "18.0")).toContain('<t t-call="theme_fixture.layout_base">');
  });

  test("link images to records of the module", () => {
    const [, id] = /\/web\/image\/theme_fixture\.(\w+)/u.exec(pages(theme))!;
    expect(textIn(moduleOf(theme.modules, "20.0"), "data/images.xml")).toContain(`id="${id}"`);
  });

  test("have the header and footer as zones whose key Odoo saves edits under", () => {
    const zones = textIn(moduleOf(theme.modules, "20.0"), "views/zones.xml");
    expect(zones).toMatch(/<template id="(oe_structure_\w+)"[^>]*><div [^>]*id="\1"/u);
  });
});

describe("the import step", () => {
  const sync = () => textIn(moduleOf(theme.modules, "20.0"), "data/sync.xml");

  test("does not leave this module's own changes marked as the user's", () => {
    expect(sync()).toMatch(/edited = views.*_theme_load\(website\).*views\.exists\(\) - edited/su);
  });

  test("assigns no attributes, which Odoo's safe_eval refuses", () => {
    const code = sync().replaceAll(/\([^()]*\)/gsu, "");
    expect(code).not.toMatch(/^\s+\w+\.\w+ = /mu);
  });

  test("knows every record of the module, so none is taken for stale", () => {
    const { files } = moduleOf(theme.modules, "20.0");
    for (const [path, content] of files) {
      if (path.endsWith(".xml") && !path.endsWith("sync.xml")) {
        for (const [, id] of String(content).matchAll(/<(?:template|record|asset) id="(\w+)"/gu)) {
          expect(sync()).toContain(`'${id}'`);
        }
      }
    }
  });
});

describe("live components", () => {
  test("stay the element Jx built when OWL has no way to say them", () => {
    const module = moduleOf(theme.modules, "20.0");
    expect(theme.warnings.join(",")).toContain("<fx-heading> uses an element whose tag is chosen");
    expect(module.files.has("static/src/js/fx-heading.js")).toBe(false);
    expect(textIn(module, "static/src/js/fx-heading_element.js")).toContain("JxElement");
    expect(module.files.has("static/src/elements/fx-heading.js")).toBe(true);
  });

  test("are all such elements on request", () => {
    const { modules } = exportSite(root, { islands: "element" });
    const { files } = moduleOf(modules, "20.0");
    expect(files.has("static/src/js/fx-counter_element.js")).toBe(true);
    expect(files.has("static/src/js/fx-counter.js")).toBe(false);
  });
});

describe("settings", () => {
  const views = (section: object, path: string) =>
    textIn(moduleOf(exportSite(root, section).modules, "20.0"), path);

  test("choose the pages", () => {
    const text = views({ pages: { exclude: ["/live"], include: [] } }, "views/pages.xml");
    expect(text).toContain("page_about");
    expect(text).not.toContain("page_live");
  });

  test("name palette colors by token or by value", () => {
    const colors = { "o-color-1": "--color-text", "o-color-2": "#abcdef" };
    const scss = views({ tokens: { colors } }, "static/src/scss/primary_variables.scss");
    expect(scss).toContain("'o-color-1': #112233");
    expect(scss).toContain("'o-color-2': #abcdef");
  });

  test("add the header's links to the menu", () => {
    const { files } = moduleOf(exportSite(root, { menu: true }).modules, "20.0");
    const all = [...files.values()].filter((file) => typeof file === "string").join("\n");
    expect(all).toContain('model="theme.website.menu"');
    expect(all).toContain("/about");
  });
});

test("pages in another language have their own layout and header", () => {
  const site = buildSite();
  const page = (body: string) =>
    `<!DOCTYPE html><html lang="ar" dir="rtl"><head><title>A</title></head><body>${body}</body></html>`;
  mkdirSync(join(site, "dist/ar"), { recursive: true });
  writeFileSync(
    join(site, "dist/ar/index.html"),
    page("<div><fx-nav><nav>AR</nav></fx-nav><main><p>x</p></main><footer>y</footer></div>"),
  );
  const { modules, warnings } = exportSite(site);
  removeSite(site);
  const module = moduleOf(modules, "20.0");
  expect(textIn(module, "views/layout.xml")).toMatch(
    /<template id="layout_base_ar".*<div class="jx_shell" lang="ar" dir="rtl">/u,
  );
  expect(textIn(module, "views/zones.xml")).toContain('id="oe_structure_jx_base_ar_header"');
  expect(warnings.join(",")).toContain("/ar: Odoo reads this as a language");
});

test("a page that only sends its reader on still does", () => {
  const site = buildSite();
  mkdirSync(join(site, "dist/old"), { recursive: true });
  writeFileSync(
    join(site, "dist/old/index.html"),
    '<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=/about/"><title>Moved</title></head><body><p>Moved</p></body></html>',
  );
  const { modules } = exportSite(site);
  removeSite(site);
  expect(textIn(moduleOf(modules, "20.0"), "views/pages.xml")).toContain(
    '<meta content="0;url=/about" http-equiv="refresh"/>',
  );
});

test("the build's own zips hold the same files as the export", () => {
  const projectConfig: any = readProjectConfig(root);
  const emitted = Odoo.emit(projectConfig.odoo, { projectConfig, root });
  expect(emitted.map(({ path }) => path)).toContain("odoo/20.0/theme_fixture.zip");
  const zip = emitted.find(({ path }) => path.includes("20.0"))!.content as Uint8Array;
  const names = Object.keys(unzipSync(zip)).map((path) => path.replace("theme_fixture/", ""));
  expect(names.toSorted()).toEqual([...moduleOf(theme.modules, "20.0").files.keys()].toSorted());
  expect(Odoo.emit({ ...projectConfig.odoo, emit: false }, { projectConfig, root })).toEqual([]);
});

test("the same build exports the same bytes", () => {
  expect(exportSite(root).modules).toEqual(theme.modules);
});
