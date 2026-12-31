/** The built page as a tree this exporter can rearrange, and the few questions it asks of one. */
import { parse, parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

export interface El {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
/** Kept because the compiler brackets slotted content with comments; never written out. */
export interface Comment {
  comment: string;
}
export type Node = El | Comment | string;

export function isEl(node: Node | undefined): node is El {
  return typeof node === "object" && "tag" in node;
}

export function isComment(node: Node): node is Comment {
  return typeof node === "object" && "comment" in node;
}

export function el(tag: string, attrs: Record<string, string> = {}, children: Node[] = []): El {
  return { attrs, children, tag };
}

function convert(node: DefaultTreeAdapterTypes.ChildNode): Node | null {
  if (node.nodeName === "#text") {
    return (node as DefaultTreeAdapterTypes.TextNode).value;
  }
  if (node.nodeName === "#comment") {
    return { comment: (node as DefaultTreeAdapterTypes.CommentNode).data };
  }
  if (node.nodeName === "#documentType") {
    return null;
  }
  const element = node as DefaultTreeAdapterTypes.Element;
  const attrs: Record<string, string> = {};
  for (const { name, prefix, value } of element.attrs) {
    attrs[prefix ? `${prefix}:${name}` : name] = value;
  }
  const source =
    "content" in element
      ? (element as DefaultTreeAdapterTypes.Template).content.childNodes
      : element.childNodes;
  return el(element.tagName, attrs, convertAll(source));
}

function convertAll(nodes: DefaultTreeAdapterTypes.ChildNode[]): Node[] {
  return nodes.map((node) => convert(node)).filter((node) => node !== null);
}

export interface Page {
  html: El;
  head: El;
  body: El;
}

export function parsePage(text: string): Page {
  const root = convertAll(parse(text).childNodes).find((node) => isEl(node))!;
  const part = (tag: string) =>
    root.children.find((node): node is El => isEl(node) && node.tag === tag) ?? el(tag);
  return { body: part("body"), head: part("head"), html: root };
}

export function parseHtml(text: string): Node[] {
  return convertAll(parseFragment(text).childNodes);
}

export function elements(node: El): El[] {
  return node.children.filter((child) => isEl(child));
}

export function isBlank(node: Node): boolean {
  return typeof node === "string" ? node.trim() === "" : isComment(node);
}

export function walk(nodes: Node[], visit: (node: El) => void): void {
  for (const node of nodes) {
    if (isEl(node)) {
      visit(node);
      walk(node.children, visit);
    }
  }
}

export function textOf(nodes: Node[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : isEl(node) ? textOf(node.children) : ""))
    .join("");
}

export function classesOf(node: El): string[] {
  return (node.attrs.class ?? "").split(/\s+/u).filter(Boolean);
}

/** Add classes at the end, once each, dropping an attribute left empty. */
export function withClasses(attrs: Record<string, string>, ...classes: string[]) {
  const all = [...new Set([...(attrs.class ?? "").split(/\s+/u), ...classes].filter(Boolean))];
  const { class: _class, ...rest } = attrs;
  return all.length > 0 ? { class: all.join(" "), ...rest } : rest;
}
