import { describe, expect, test } from "bun:test";
import { StyleBook, scopeSelector } from "../src/styles.ts";

const OURS = ":is(.jx_shell, .jx_chrome)";

test.each([
  ["h1", ":where(.jx_shell, .jx_chrome) h1"],
  ["html", "html"],
  ["html.dark", "html.dark"],
  ["html.dark .x", `html.dark ${OURS} .x`],
  ["html.dark body", `html.dark ${OURS}`],
  ["body.home > p", `${OURS}.home > p`],
  ["html > body", OURS],
  ["html[lang=ar] body", `${OURS}[lang=ar]`],
  ["[dir=rtl] .x", `${OURS}[dir=rtl] .x`],
  ["main > h2", ":where(.jx_shell, .jx_chrome) .jx_main > h2"],
  ["html-viewer", ":where(.jx_shell, .jx_chrome) html-viewer"],
])("scopes %s", (selector, scoped) => {
  expect(scopeSelector(selector)).toBe(scoped);
});

describe("the style book", () => {
  const book = () =>
    new StyleBook({ rewriteUrl: (url) => url, shapes: new Map([["x-card", "shape"]]) });

  test("gives the site's own element what <html> would have passed down", () => {
    const styles = book();
    styles.addPage([{ base: "/", css: "html { font-family: Lora; font-size: 62.5% }" }]);
    const css = styles.text();
    expect(css).toContain(
      "html :where(.jx_shell, .jx_chrome) { font-family: Lora; font-size: 1rem }",
    );
    expect(css).toContain("html { font-family: Lora; font-size: 62.5% }");
  });

  test("names a page class after its rules, so equal ones share a name", () => {
    const styles = book();
    const css = ".jx-1 { color: red } .jx-2 { color: red } .jx-3 { color: blue }";
    const names = styles.addPage([{ base: "/", css }]);
    expect(names.get("jx-1")).toBe(names.get("jx-2")!);
    expect(names.get("jx-1")).not.toBe(names.get("jx-3")!);
  });

  test("repeats a position with the weight to win over Odoo's rule for sections", () => {
    const styles = book();
    styles.addPage([{ base: "/", css: ".x-card-0::before { position: absolute }" }]);
    expect(styles.text()).toMatch(
      /\.x-card-\w+-0:not\(\.jx_\.jx_\)::before \{ position: absolute \}/u,
    );
  });
});
