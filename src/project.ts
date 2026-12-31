/** The Jx project on disk: its built pages, its component definitions, and its static files. */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
import { eraseDocument } from "@jxsuite/erase";
import { isJsonObject, isMappedArray, isNonNullObject, isString } from "@jxsuite/schema/guards";
import { parseNativeDocument } from "@jxsuite/schema/jxn";
import {
  parseProjectSource,
  pickProjectFileName,
  projectFileConflict,
} from "@jxsuite/schema/project-file";
import type { JxDocument, JxElement, JxMappedArray } from "@jxsuite/schema/types";
import { hash } from "./names.ts";

/** What this exporter reads of `project.json`. */
export interface ProjectConfig {
  name?: string | undefined;
  url?: string | undefined;
  defaults?: { layout?: string | undefined } | undefined;
  build?: { outDir?: string | undefined } | undefined;
  content?: unknown;
  style?: unknown;
  odoo?: unknown;
}

export function readProjectConfig(root: string): ProjectConfig {
  const name = pickProjectFileName((candidate) => existsSync(join(root, candidate)));
  if (name === null) {
    throw new Error(`${root} is not a Jx project: it has no project.jxn or project.json`);
  }
  if (name === "conflict") {
    throw new Error(projectFileConflict(root));
  }
  /* SAFETY: every member this exporter reads is checked where it is used, or declared by Jx. */
  return parseProjectSource(readFileSync(join(root, name), "utf8"), name) as ProjectConfig;
}

export interface BuiltPage {
  /** The route as Odoo serves it: no trailing slash, except the home page's. */
  url: string;
  html: string;
}

export function routeOf(path: string): string {
  const trimmed = path.replace(/(?:\/index)?\.html$/u, "").replace(/\/+$/u, "");
  return trimmed === "" || trimmed === "/index" ? "/" : trimmed;
}

function* files(dir: string): Generator<string> {
  if (!existsSync(dir)) {
    return;
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* files(path);
    } else {
      yield path;
    }
  }
}

function fileAt(base: string, path: string): Uint8Array | null {
  const target = resolve(base, `.${posix.resolve("/", path)}`);
  return existsSync(target) && statSync(target).isFile() ? readFileSync(target) : null;
}

export class Project {
  readonly root: string;
  readonly dist: string;
  readonly config: ProjectConfig;

  constructor(root: string, config: ProjectConfig) {
    this.root = root;
    this.config = config;
    this.dist = resolve(root, config.build?.outDir ?? "./dist");
  }

  /**
   * Every page the build wrote. A document that came from `public/` as it is was never a route, so
   * it is not a page; the site's own error page is Odoo's to answer.
   */
  pages(): BuiltPage[] {
    const found: BuiltPage[] = [];
    for (const path of files(this.dist)) {
      const at = relative(this.dist, path).split(sep).join("/");
      if (!at.endsWith(".html") || at === "404.html" || at === "404/index.html") {
        continue;
      }
      if (existsSync(join(this.root, "public", at))) {
        continue;
      }
      found.push({ html: readFileSync(path, "utf8"), url: routeOf(`/${at}`) });
    }
    return found.toSorted((a, b) => (a.url < b.url ? -1 : 1));
  }

  /**
   * A file the site serves at `path`. `public/` and an external collection's folder are looked in
   * as well as the build, because during `jx build` neither has been copied into it yet.
   */
  served(path: string): Uint8Array | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return null;
    }
    const own = fileAt(join(this.root, "public"), decoded) ?? fileAt(this.dist, decoded);
    if (own !== null) {
      return own;
    }
    const [, area, type, ...rest] = decoded.split("/");
    const { content } = this.config;
    if (area !== "content" || type === undefined || !isJsonObject(content)) {
      return null;
    }
    const entry = content[type];
    const source = isJsonObject(entry) ? entry.source : undefined;
    return isString(source) ? fileAt(resolve(this.root, source), rest.join("/")) : null;
  }

  text(path: string): string | null {
    const bytes = this.served(path);
    return bytes === null ? null : new TextDecoder().decode(bytes);
  }

  /** Every readable document in a project folder, with what stopped the others. */
  documents(folder: string): { docs: Map<string, JxDocument>; problems: string[] } {
    const docs = new Map<string, JxDocument>();
    const problems: string[] = [];
    for (const path of files(join(this.root, folder))) {
      if (!/\.(?:json|jxn)$/u.test(path) || path.endsWith(".schema.json")) {
        continue;
      }
      const at = relative(this.root, path).split(sep).join("/");
      try {
        docs.set(at, eraseDocument(parseNativeDocument(readFileSync(path, "utf8"), at), at, []));
      } catch (error) {
        problems.push(`${at}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { docs, problems };
  }
}

/** A document node, or the repeater standing among an element's children. */
export type DocNode = JxElement | JxMappedArray;

export function childNodes(def: JxElement): DocNode[] {
  const children: unknown = def.children;
  const list: unknown[] = Array.isArray(children)
    ? children
    : isMappedArray(children)
      ? [children]
      : [];
  /* SAFETY: a parsed document's child that is an object is an element or a repeater. */
  return list.filter((child) => isNonNullObject(child)) as DocNode[];
}

/**
 * Every element the compiler gives a style handle, in the order it numbers them. This must walk as
 * `walkStyleScopes` in `@jxsuite/compiler` does: the element, its children with a repeater's
 * template in the repeater's place, then its `$switch` cases. `tests/owl.test.ts` holds the two
 * together over a real build.
 */
export function styledNodes(def: JxElement): { node: JxElement; path: string }[] {
  const found: { node: JxElement; path: string }[] = [];
  const visit = (node: DocNode, path: string): void => {
    if (isMappedArray(node)) {
      if (node.map) {
        visit(node.map as JxElement, `${path}*`);
      }
      return;
    }
    const tag = isString(node.tagName) ? node.tagName : "div";
    const here = `${path}/${tag}`;
    if (node.style) {
      found.push({ node, path: here });
    }
    visitChildren(node, here);
  };
  const visitChildren = (node: JxElement, path: string): void => {
    for (const [index, child] of childNodes(node).entries()) {
      visit(child, `${path}.${index}`);
    }
    if (isNonNullObject(node.cases)) {
      for (const [key, child] of Object.entries(node.cases)) {
        if (isNonNullObject(child)) {
          visit(child as JxElement, `${path}?${key}`);
        }
      }
    }
  };
  for (const [index, child] of childNodes(def).entries()) {
    visit(child, String(index));
  }
  return found;
}

/** A short hash of which elements a component styles and where they sit, and of nothing else. */
export function shapeOf(def: JxElement): string {
  return hash(
    styledNodes(def)
      .map(({ path }) => path)
      .join("\n"),
  ).slice(0, 5);
}
