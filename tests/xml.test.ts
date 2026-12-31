import { expect, test } from "bun:test";
import { convertNodes } from "../src/content.ts";
import { el } from "../src/html.ts";
import { toHtml, toOwlXml, toXml } from "../src/xml.ts";

test("text is escaped once for each reader it passes", () => {
  const node = el("code", {}, ["<b> & \u00A0"]);
  /* Odoo's server reads the XML, then writes the text out as it stands. */
  expect(toXml(node)).toBe("<code>&amp;lt;b&amp;gt; &amp;amp; \u00A0</code>");
  expect(toOwlXml(node)).toBe("<code>&lt;b&gt; &amp; \u00A0</code>");
  expect(toHtml(node)).toBe("<code>&lt;b&gt; &amp; \u00A0</code>");
});

test("script and style text is not HTML-escaped", () => {
  const node = el("style", {}, ["a > b {}"]);
  expect(toXml(node)).toBe("<style>a &gt; b {}</style>");
  expect(toHtml(node)).toBe("<style>a > b {}</style>");
});

test("attributes XML cannot hold are left out", () => {
  expect(toXml(el("a", { "@click": "x", "xlink:href": "#a" }))).toBe('<a href="#a"></a>');
});

test("touching inline elements differ, so Odoo's editor does not join them", () => {
  const context: any = {
    classes: new Map(),
    islands: new Set(),
    styles: { rename: (c: string) => c },
  };
  const star = () => el("span", { class: "star" }, ["*"]);
  const out = convertNodes([star(), star(), star(), " ", star(), el("i", {}, [])], context);
  expect(out.map((node) => toHtml(node)).join("")).toBe(
    '<span class="star">*</span><span class="star" data-jx-part="2">*</span><span class="star">*</span> <span class="star">*</span><i data-jx-part="1"></i>',
  );
});
