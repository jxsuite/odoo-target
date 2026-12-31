/**
 * Writes trees as the XML Odoo's data loader reads. Strict XML rather than HTML: void elements
 * close themselves, only the five XML entities exist, and an attribute always has a value.
 */
import { isComment, isEl } from "./html.ts";
import type { El, Node } from "./html.ts";

const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);
/** Content that carries its own whitespace, so nothing may be added to or taken from it. */
const PREFORMATTED = new Set(["pre", "textarea", "script", "style"]);

/** Elements whose text HTML does not unescape either. */
const RAW = new Set(["iframe", "noembed", "noframes", "script", "style", "xmp"]);

/* Characters XML 1.0 has no way to write, even as a reference. */
// oxlint-disable-next-line no-control-regex
const UNWRITABLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu;

export function escapeText(text: string): string {
  return text
    .replaceAll(UNWRITABLE, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function escapeAttr(text: string): string {
  return escapeText(text)
    .replaceAll('"', "&quot;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\t", "&#9;");
}

/** Attribute names HTML accepts and XML does not (`@click`, `:style`) have no Odoo meaning. */
const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/u;

function attribute([name, value]: [string, string]): string {
  return ` ${name}="${escapeAttr(value)}"`;
}

/**
 * An element or text as XML.
 *
 * `xlink:` is unprefixed, which every current browser accepts in SVG, because a bare prefix is a
 * parse error to lxml and declaring it would put a namespace on every ancestor.
 */
export function toXml(node: Node): string {
  /* Twice: Odoo reads the XML and writes a template's text into the page as it stands, so text
	   escaped once would come out as markup. */
  return write(node, (text) => escapeText(escapeText(text)), escapeText);
}

/** The same for an OWL template, which is XML and treats text as text. */
export function toOwlXml(node: Node): string {
  return write(node, escapeText, escapeText);
}

/** The same as HTML, for markup a script puts in the page. */
export function toHtml(node: Node): string {
  return write(node, escapeText, (text) => text);
}

type Escape = (text: string) => string;

function write(node: Node, escape: Escape, escapeRaw: Escape): string {
  if (typeof node === "string") {
    return escape(node);
  }
  if (isComment(node)) {
    return "";
  }
  const attrs = Object.entries(node.attrs)
    .map(([name, value]): [string, string] => [name.replace(/^xlink:/u, ""), value])
    .filter(([name]) => NAME.test(name) && !name.startsWith("xmlns:") && !name.startsWith("xml:"))
    .map((entry) => attribute(entry))
    .join("");
  if (node.children.length === 0) {
    /* An empty non-void element keeps its closing tag: `<div/>` reads the same to lxml, but the
		   builder shows an author this text, and HTML would leave the div open. */
    return VOID.has(node.tag) || node.tag === "t"
      ? `<${node.tag}${attrs}/>`
      : `<${node.tag}${attrs}></${node.tag}>`;
  }
  const inner = node.children.map((child) =>
    typeof child === "string" && RAW.has(node.tag)
      ? escapeRaw(child)
      : write(child, escape, escapeRaw),
  );
  return `<${node.tag}${attrs}>${inner.join("")}</${node.tag}>`;
}

export function allXml(nodes: Node[]): string {
  return nodes.map((node) => toXml(node)).join("");
}

/** Drop comments and collapse whitespace the browser would, so output does not echo the build's. */
export function tidy(nodes: Node[], preformatted = false): Node[] {
  const out: Node[] = [];
  for (const node of nodes) {
    if (isComment(node)) {
      continue;
    }
    if (isEl(node)) {
      const inner = preformatted || PREFORMATTED.has(node.tag);
      out.push({ ...node, children: tidy(node.children, inner) } satisfies El);
    } else {
      const last = out.at(-1);
      const text = preformatted ? node : node.replaceAll(/[\t\n\f\r ]+/gu, " ");
      if (typeof last === "string") {
        out[out.length - 1] = preformatted ? last + text : (last + text).replaceAll(/ {2,}/gu, " ");
      } else {
        out.push(text);
      }
    }
  }
  return out;
}
