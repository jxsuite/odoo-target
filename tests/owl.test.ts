/** The generated components, mounted by the two generations of OWL that Odoo ships. */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ExportResult } from "../src/export.ts";
import { buildSite, change, exportSite, moduleOf, removeSite, textIn } from "./site.ts";

const require = createRequire(import.meta.url);
let root = "";
let result: ExportResult;
const folders: string[] = [];

beforeAll(() => {
  root = buildSite((site) => {
    const file = "components/fx-panel.json";
    change(site, file, '"textContent": "${state.note}"', '"innerHTML": "${state.note}"');
  });
  result = exportSite(root);
  GlobalRegistrator.register({ url: "https://example.com/about" });
  /* OWL patches this class, which happy-dom has and does not name. */
  const { constructor } = document.body.classList;
  Object.assign(globalThis, { DOMTokenList: constructor });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
  removeSite(root);
  for (const folder of folders) {
    rmSync(folder, { force: true, recursive: true });
  }
});
afterEach(() => document.body.replaceChildren());

/** Put the component's files where they can be imported outside Odoo. */
async function load(series: "20.0" | "18.0", owlPackage: string) {
  const folder = mkdtempSync(join(tmpdir(), "jx-owl-"));
  folders.push(folder);
  const owl = require.resolve(owlPackage);
  const module = moduleOf(result.modules, series);
  for (const name of ["jx.js", "fx-counter.js", "fx-panel.js"]) {
    const code = textIn(module, `static/src/js/${name}`)
      .replace('"@odoo/owl"', JSON.stringify(owl))
      .replace('"@web/core/registry"', '"./registry.js"')
      .replace('"./jx"', '"./jx.js"')
      .replace('"./fx-counter"', '"./fx-counter.js"');
    writeFileSync(join(folder, name), code);
  }
  writeFileSync(
    join(folder, "registry.js"),
    "export const registry = { category: () => ({ add() {} }) };",
  );
  const { FxCounter } = await import(join(folder, "fx-counter.js"));
  const { FxPanel } = await import(join(folder, "fx-panel.js"));
  return { FxCounter, FxPanel, owl: await import(owl) };
}

const CLICKS = { label: "Clicks & <taps>" };
const settled = () => Bun.sleep(40);

describe.each([
  ["20.0", "owl3"],
  ["18.0", "@odoo/owl"],
] as const)("in Odoo %s", (series, owlPackage) => {
  async function mounted(
    before: string,
    props: object = CLICKS,
    name: "FxCounter" | "FxPanel" = "FxCounter",
  ) {
    document.body.innerHTML = `<owl-component name="x">${before}</owl-component>`;
    const target = document.querySelector("owl-component")!;
    const { owl, ...components } = await load(series, owlPackage);
    await owl.mount(components[name], target, { props });
    await settled();
    return target;
  }

  test("draws the state, answers a click and writes attributes as HTML does", async () => {
    const target = await mounted("");
    const button = target.querySelector("button")!;
    expect(button.textContent).toBe("Clicks & <taps>: 0");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(target.querySelectorAll("li")[1]!.textContent).toBe("b & 1");
    button.click();
    button.click();
    await settled();
    expect(button.textContent).toBe("Clicks & <taps>: 2");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(target.querySelector("ul")!.getAttribute("style")).toContain("block");
    expect(target.querySelector("fx-counter")!.hasAttribute("style")).toBe(false);
  });

  test("replaces the fallback, and what a builder save left in its place", async () => {
    const left = '<div data-jx-fallback="1"><fx-counter></fx-counter></div>';
    for (const before of [left, "<fx-counter><button>old</button></fx-counter>"]) {
      const target = await mounted(before);
      expect(target.querySelectorAll("fx-counter")).toHaveLength(1);
      expect(target.textContent).not.toContain("old");
    }
  });

  test("holds other components, markup and what the page put inside", async () => {
    const props = { jxSlots: { "": "<em>Slotted</em>" }, note: "<b>Bold</b>" };
    const target = await mounted("", props, "FxPanel");
    const [toggle, inner] = target.querySelectorAll("button");
    expect(target.querySelector("div em")!.textContent).toBe("Slotted");
    expect(target.querySelector("p b")!.textContent).toBe("Bold");
    expect(target.querySelector("div")!.hasAttribute("hidden")).toBe(true);
    toggle!.click();
    inner!.click();
    await settled();
    expect(toggle!.textContent).toBe("Close");
    expect(target.querySelector("div")!.hasAttribute("hidden")).toBe(false);
    expect(inner!.textContent).toBe("Inner: 1");
  });

  test("fills in a prop that holds the page's address", async () => {
    const target = await mounted("", { jxPath: { label: false } });
    expect(target.querySelector("button")!.textContent).toBe("/about: 0");
  });
});
