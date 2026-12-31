/**
 * Tells a page's own content from the layout around it, in HTML where the two are one tree.
 *
 * The layout document says where its `<slot>` is and what stands on either side at every level. A
 * built page came from that layout when the same tags stand in the same places, and then the slot's
 * position holds the page's content.
 */
import { isJsonObject, isMappedArray, isString } from "@jxsuite/schema/guards";
import type { JxDocument, JxElement } from "@jxsuite/schema/types";
import { isEl } from "./html.ts";
import type { El, Node } from "./html.ts";
import { childNodes } from "./project.ts";
import type { DocNode } from "./project.ts";

/** One element between the page and `<body>`, with what the layout puts beside the page in it. */
export interface Level {
  element: El;
  before: Node[];
  after: Node[];
}

export interface Split {
  /** The layout's name, or null when no layout document matched. */
  layout: string | null;
  /** Outermost first. */
  levels: Level[];
  content: Node[];
}

interface Step {
  tag: string;
  before: (string | null)[];
  after: (string | null)[];
}

/** A tag the layout decides at build time (a repeater, a `$switch`) matches whatever is there. */
function tagOf(node: DocNode): string | null {
  const tag = isMappedArray(node) ? null : (node.tagName ?? "div");
  return isString(tag) ? tag : null;
}

/** The way from a layout's root to its slot, or null for a layout this cannot follow. */
export function slotPath(root: JxElement): Step[] | null {
  const tag = tagOf(root);
  const children = childNodes(root);
  /* A repeater before the slot writes any number of elements, so positions would mean nothing. */
  if (tag === null || children.some((child) => isMappedArray(child))) {
    return null;
  }
  for (const [index, child] of children.entries()) {
    const rest =
      !isMappedArray(child) && child.tagName === "slot" ? [] : slotPath(child as JxElement);
    if (rest !== null) {
      const tags = children.map((sibling) => tagOf(sibling));
      return [{ after: tags.slice(index + 1), before: tags.slice(0, index), tag }, ...rest];
    }
  }
  return null;
}

const NOT_CONTENT = new Set(["script", "style", "link", "template", "noscript"]);

function contentElements(nodes: Node[]): { at: number; element: El }[] {
  return nodes.flatMap((node, at) =>
    isEl(node) && !NOT_CONTENT.has(node.tag) ? [{ at, element: node }] : [],
  );
}

function sameTags(found: { element: El }[], wanted: (string | null)[]): boolean {
  return (
    found.length === wanted.length &&
    wanted.every((tag, index) => tag === null || tag === found[index]!.element.tag)
  );
}

function follow(element: El, steps: Step[]): { levels: Level[]; content: Node[] } | null {
  const [step, ...rest] = steps;
  if (step === undefined || element.tag !== step.tag) {
    return null;
  }
  const present = contentElements(element.children);
  const { after, before } = step;
  const first = present.slice(0, before.length);
  const last = after.length > 0 ? present.slice(-after.length) : [];
  if (
    present.length < before.length + after.length ||
    !sameTags(first, before) ||
    !sameTags(last, after)
  ) {
    return null;
  }
  const start = first.length > 0 ? first.at(-1)!.at + 1 : 0;
  const end = last.length > 0 ? last[0]!.at : element.children.length;
  const inside = element.children.slice(start, end);
  const level: Level = {
    after: element.children.slice(end),
    before: element.children.slice(0, start),
    element,
  };
  if (rest.length === 0) {
    return { content: inside, levels: [level] };
  }
  const next = contentElements(inside);
  if (next.length !== 1) {
    return null;
  }
  const deeper = follow(next[0]!.element, rest);
  return deeper && { content: deeper.content, levels: [level, ...deeper.levels] };
}

/** Without a layout that matches, the page's `<main>` is the best evidence of where it begins. */
function aroundMain(body: Node[]): Omit<Split, "layout"> | null {
  for (const node of body) {
    if (!isEl(node)) {
      continue;
    }
    if (node.tag === "main") {
      return { content: node.children, levels: [{ after: [], before: [], element: node }] };
    }
    const inner = aroundMain(node.children);
    if (inner !== null) {
      /* Siblings of the element that holds `<main>` belong to that element's parent. */
      const holder = inner.levels[0]!.element;
      const index = node.children.indexOf(holder);
      const level: Level = {
        after: node.children.slice(index + 1),
        before: node.children.slice(0, index),
        element: node,
      };
      return { content: inner.content, levels: [level, ...inner.levels] };
    }
  }
  return null;
}

export interface LayoutDoc {
  name: string;
  steps: Step[][];
}

/** Every layout with its own chain of layouts resolved, the project's default first. */
export function readLayouts(
  docs: ReadonlyMap<string, JxDocument>,
  defaultLayout: string | undefined,
): LayoutDoc[] {
  const normal = (path: string) => path.replace(/^\.?\//u, "");
  const chain = (path: string, seen: string[]): Step[][] | null => {
    const doc = docs.get(path);
    if (doc === undefined || seen.includes(path)) {
      return null;
    }
    const steps = slotPath(doc);
    if (steps === null) {
      return null;
    }
    const parent: unknown = isJsonObject(doc) ? doc.$layout : undefined;
    if (!isString(parent) || parent === "") {
      return [steps];
    }
    const outer = chain(normal(parent), [...seen, path]);
    return outer && [...outer, steps];
  };
  const first = defaultLayout === undefined ? "" : normal(defaultLayout);
  return [...docs.keys()]
    .toSorted((a, b) => Number(b === first) - Number(a === first))
    .flatMap((path) => {
      const steps = chain(path, []);
      return steps ? [{ name: path.replaceAll(/^layouts\/|\.\w+$/gu, ""), steps }] : [];
    });
}

function through(body: Node[], chain: Step[][]): Omit<Split, "layout"> | null {
  let content = body;
  const levels: Level[] = [];
  for (const steps of chain) {
    const roots = contentElements(content);
    const found = roots.length === 1 ? follow(roots[0]!.element, steps) : null;
    if (found === null) {
      return null;
    }
    ({ content } = found);
    levels.push(...found.levels);
  }
  return { content, levels };
}

export function splitPage(body: El, layouts: LayoutDoc[]): Split {
  /* A layout nested in another also matches as the outer one alone, so the longest match wins. */
  let best: Split | null = null;
  for (const { name, steps } of layouts) {
    const found = through(body.children, steps);
    if (found !== null && (best === null || found.levels.length > best.levels.length)) {
      best = { ...found, layout: name };
    }
  }
  if (best !== null) {
    return best;
  }
  const main = aroundMain(body.children);
  return main ? { ...main, layout: null } : { content: body.children, layout: null, levels: [] };
}
