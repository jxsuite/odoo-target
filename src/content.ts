/** Built HTML as QWeb: addresses rewritten, live components made islands, blocks made editable. */
import type { AssetStore } from "./assets.ts";
import { classesOf, el, isBlank, isComment, isEl, walk, withClasses } from "./html.ts";
import type { El, Node } from "./html.ts";
import { label, snake } from "./names.ts";
import { BLOCK, rewriteCssUrls } from "./styles.ts";
import type { StyleBook } from "./styles.ts";
import { toHtml } from "./xml.ts";

export interface ContentContext {
  module: string;
  /** The route this markup was built for, which relative addresses start from. */
  url: string;
  assets: AssetStore;
  styles: StyleBook;
  /** What this page's own style classes are called in the exported sheet. */
  classes: ReadonlyMap<string, string>;
  /** Component tags that mount as islands. */
  islands: ReadonlySet<string>;
  warn: (message: string) => void;
}

/** Whether the build left an instance to be drawn in the browser. It marks the ones it finished. */
export function isLive(node: El): boolean {
  return node.tag.includes("-") && !("data-jx-static" in node.attrs);
}

/** Attributes the build leaves for its own runtime. */
const BUILD_ATTRIBUTE = /^(?:data-jx-|data-bind$|data-list$)/u;
const SLOT_OPEN = /^jx-slot (\d+) (.*)$/u;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export function mapStrings(value: JsonValue, change: (text: string) => string): JsonValue {
  if (typeof value === "string") {
    return change(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => mapStrings(entry, change));
  }
  return value !== null && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, mapStrings(entry, change)]),
      )
    : value;
}

/** An instance's own children, by the slot each was given to, read back out of the prerender. */
export function slottedNodes(host: El): Map<string, Node[]> {
  const groups = new Map<string, Node[]>();
  const id = host.attrs["data-jx-slots"];
  if (id === undefined) {
    return groups;
  }
  const visit = (nodes: Node[]): void => {
    let open: Node[] | null = null;
    for (const node of nodes) {
      if (isComment(node)) {
        const match = SLOT_OPEN.exec(node.comment);
        if (match?.[1] === id) {
          const name = decodeURIComponent(match[2]!);
          open = groups.get(name) ?? [];
          groups.set(name, open);
        } else if (node.comment === `/jx-slot ${id}`) {
          open = null;
        }
        continue;
      }
      if (open !== null) {
        open.push(node);
      } else if (isEl(node)) {
        visit(node.children);
      }
    }
  };
  visit(host.children);
  return groups;
}

function convertAttributes(node: El, context: ContentContext): Record<string, string> {
  const { assets, classes, styles, url: base } = context;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(node.attrs)) {
    if (
      BUILD_ATTRIBUTE.test(name) ||
      name === "srcset" ||
      name === "sizes" ||
      name === "imagesizes"
    ) {
      continue;
    }
    if (/^(?:t-|t$|groups$|position$)/u.test(name)) {
      context.warn(
        `dropped the attribute ${name} from <${node.tag}>: Odoo would read it as an instruction`,
      );
      continue;
    }
    if (/^[:@.]/u.test(name)) {
      continue;
    }
    if (name === "class") {
      const renamed = styles.rename(value, classes);
      if (renamed !== "") {
        out.class = renamed;
      }
    } else if (name === "style") {
      out.style = rewriteCssUrls(value, (url) => assets.image(url, base));
    } else if (name === "src") {
      out.src = node.tag === "img" ? assets.image(value, base) : assets.file(value, base);
    } else if (name === "poster") {
      out.poster = assets.file(value, base);
    } else if (name === "href" || name === "xlink:href") {
      out[name] =
        node.tag === "a" || node.tag === "area"
          ? assets.link(value, base)
          : assets.file(value, base);
    } else if (name === "action" || name === "formaction") {
      out[name] = assets.link(value, base);
    } else {
      out[name] = value;
    }
  }
  return out;
}

function island(node: El, context: ContentContext): El {
  const props = JSON.parse(node.attrs["data-jx-props"] || "{}") as Record<string, JsonValue>;
  const slots: Record<string, string> = {};
  for (const [name, nodes] of slottedNodes(node)) {
    slots[name] = convertNodes(nodes, context)
      .map((child) => toHtml(child))
      .join("");
  }
  const given = mapStrings(props, (text) => context.assets.value(text)) as Record<
    string,
    JsonValue
  >;
  if (Object.keys(slots).length > 0) {
    given.jxSlots = slots;
  }
  /* What the page's author put on the element itself goes on the element the component renders. */
  const host = convertAttributes(node, context);
  if (Object.keys(host).length > 0) {
    given.jxAttrs = host;
  }
  return el(
    "owl-component",
    { name: `${context.module}.${node.tag}`, props: JSON.stringify(given) },
    [
      /* What a search engine and a reader without scripts see. The component removes it. */
      el("div", { "data-jx-fallback": "1" }, [
        el(node.tag, host, convertNodes(node.children, context, false)),
      ]),
    ],
  );
}

export function convertNode(node: Node, context: ContentContext, live = true): Node[] {
  if (!isEl(node)) {
    return [node];
  }
  if (node.tag === "picture") {
    /* Odoo resizes its own images, and its editor replaces an `<img>`, not a set of sources. */
    const image = node.children.find((child) => isEl(child) && child.tag === "img");
    return image === undefined ? [] : convertNode(image, context, live);
  }
  if (live && isLive(node) && context.islands.has(node.tag)) {
    return [island(node, context)];
  }
  return [
    {
      attrs: convertAttributes(node, context),
      children: convertNodes(node.children, context, live),
      tag: node.tag,
    },
  ];
}

export function convertNodes(nodes: Node[], context: ContentContext, live = true): Node[] {
  return keepApart(nodes.flatMap((node) => convertNode(node, context, live)));
}

/** What the website builder's editor takes for text formatting. */
const FORMATTING = new Set("b code em font i s span strong u".split(" "));

/**
 * The editor tidies these all over the page as soon as someone edits any of it: it joins two that
 * touch and have the same attributes, and Odoo 18's drops one that has none. That would turn a row
 * of five stars into one, take the items out of a flex row, and count the header and footer as
 * edited. An attribute that tells neighbours apart keeps them as they are.
 */
function keepApart(nodes: Node[]): Node[] {
  let previous = "";
  let second = false;
  return nodes.map((node) => {
    if (isComment(node)) {
      return node;
    }
    if (!isEl(node) || !FORMATTING.has(node.tag)) {
      previous = "";
      return node;
    }
    const key = JSON.stringify([node.tag, Object.entries(node.attrs).toSorted()]);
    second = key === previous && !second;
    previous = key;
    return second || Object.keys(node.attrs).length === 0
      ? { ...node, attrs: { ...node.attrs, "data-jx-part": second ? "2" : "1" } }
      : node;
  });
}

/** The snippet a component is in the website builder's palette. */
export function snippetName(tag: string): string {
  return `s_jx_${snake(tag)}`;
}

/** The component an island or a static host stands for. */
export function componentOf(node: El, module: string): string | null {
  if (node.tag === "owl-component") {
    return node.attrs.name?.slice(module.length + 1) ?? null;
  }
  return node.tag.includes("-") ? node.tag : null;
}

/**
 * One of a page's top-level elements as a block the website builder can select, move, copy and
 * delete, which it does for a `<section>`. A component's own tag has to stay, because its styles
 * are written for it, so the section goes around it.
 */
export function block(node: Node, module: string): Node {
  if (!isEl(node)) {
    return isBlank(node) ? node : el("section", { class: BLOCK }, [node]);
  }
  const component = componentOf(node, module);
  if (component !== null) {
    const name = snippetName(component);
    return el(
      "section",
      { class: `${name} ${BLOCK}`, "data-name": label(component), "data-snippet": name },
      [node],
    );
  }
  const heading =
    node.attrs["aria-label"] ?? label(classesOf(node).length > 0 ? node.tag : "section");
  if (node.tag === "section") {
    return { ...node, attrs: { ...withClasses(node.attrs, BLOCK), "data-name": heading } };
  }
  return el("section", { class: BLOCK, "data-name": heading }, [node]);
}

/** Take every `<style>`, `<link>` and `<script>` out of a tree, leaving those inside an SVG. */
export function extract(nodes: Node[], taken: El[]): Node[] {
  return nodes.flatMap((node): Node[] => {
    if (!isEl(node) || node.tag === "svg") {
      return [node];
    }
    if (node.tag === "style" || node.tag === "link" || node.tag === "script") {
      taken.push(node);
      return [];
    }
    node.children = extract(node.children, taken);
    return [node];
  });
}

export function usesPageState(nodes: Node[]): boolean {
  let found = false;
  walk(nodes, (node) => {
    found ||= Object.keys(node.attrs).some((name) => name === "data-bind" || /^[:@.]/u.test(name));
  });
  return found;
}
