/** The JavaScript a site's live components need in Odoo. */
import type { JxDocument } from "@jxsuite/schema/types";
import type { AssetStore } from "./assets.ts";
import type { Series } from "./config.ts";
import { pascal } from "./names.ts";
import { emitComponent, UnsupportedError } from "./owl/emit.ts";
import type { EmitContext } from "./owl/emit.ts";
import { elementSource, owlOf, runtimeSource } from "./owl/runtime.ts";
import type { Project } from "./project.ts";
import type { StyleBook } from "./styles.ts";

export interface IslandInput {
  module: string;
  series: Series;
  mode: "owl" | "element";
  live: ReadonlySet<string>;
  components: ReadonlyMap<string, JxDocument>;
  project: Project;
  assets: AssetStore;
  styles: StyleBook;
  warn: (message: string) => void;
}

export interface Islands {
  files: Map<string, string>;
  /** Files the frontend bundle loads, in order. */
  assets: string[];
}

const FOLDER = "static/src/js";
const ELEMENTS = "static/src/elements";

/** Every component `roots` draw, or the reason one of them cannot be written in OWL. */
function emitTree(
  root: string,
  input: IslandInput,
  context: EmitContext,
  done: ReadonlyMap<string, string>,
): Map<string, string> {
  const emitted = new Map<string, string>();
  const visit = (tag: string, path: string[]): void => {
    if (path.includes(tag)) {
      /* Odoo's module loader refuses files that import each other. */
      throw new UnsupportedError(`<${tag}>, which contains itself`);
    }
    if (done.has(tag) || emitted.has(tag)) {
      return;
    }
    const doc = input.components.get(tag);
    if (doc === undefined) {
      throw new UnsupportedError(`<${tag}>, whose source is not in the project`);
    }
    const { source, uses } = emitComponent(tag, doc, context);
    for (const used of uses) {
      visit(used, [...path, tag]);
    }
    emitted.set(tag, source);
  };
  visit(root, []);
  return emitted;
}

/** The build's own custom elements, and what they import, addressed from the module. */
class Elements {
  readonly #input: IslandInput;
  readonly files = new Map<string, string>();

  constructor(input: IslandInput) {
    this.#input = input;
  }

  /** Copy a script and everything it imports. Answers its name in the module. */
  add(path: string): string {
    const name = path.split("/").at(-1)!;
    const target = `${ELEMENTS}/${name}`;
    if (this.files.has(target)) {
      return name;
    }
    const code = this.#input.project.text(path);
    if (code === null) {
      throw new Error(
        `${path} is not in the build: it was made by an older version. Update @jxsuite/compiler and build again`,
      );
    }
    this.files.set(target, code);
    const rewritten = code
      .replaceAll(
        /(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\2/gu,
        (whole, keyword: string, quote: string, specifier: string) => {
          const from = this.#resolve(specifier, path);
          return from === null ? whole : `${keyword}${quote}./${this.add(from)}${quote}`;
        },
      )
      .replaceAll(
        /(?<![\w./-])([a-z][\w.]*-[\w.-]*?)-(\d+)(?![\w-])/gu,
        (whole, tag: string, n: string) =>
          this.#input.components.has(tag) ? this.#input.styles.componentClass(tag, n) : whole,
      );
    this.files.set(target, rewritten);
    return name;
  }

  #resolve(specifier: string, from: string): string | null {
    if (specifier === "@vue/reactivity") {
      return "/assets/vue-reactivity.js";
    }
    if (specifier === "lit-html") {
      return "/assets/lit-html.js";
    }
    return /^\.{0,2}\//u.test(specifier) ? new URL(specifier, `https://x${from}`).pathname : null;
  }
}

export function buildIslands(input: IslandInput): Islands {
  const { assets, live, mode, module, series, styles, warn } = input;
  if (live.size === 0) {
    return { assets: [], files: new Map() };
  }
  const owl = owlOf(series);
  const context: EmitContext = {
    attribute: (tag, name, value) => {
      if (name === "href" || name === "xlink:href") {
        return tag === "a" || tag === "area" ? assets.link(value) : assets.file(value);
      }
      if (name === "src" || name === "poster") {
        return tag === "img" ? assets.image(value) : assets.file(value);
      }
      return value;
    },
    componentClass: (tag, n) => styles.componentClass(tag, n),
    components: input.components,
    module,
    owl,
    value: (text) => assets.value(text),
  };
  const written = new Map<string, string>();
  const elements = new Elements(input);
  const wrapped = new Map<string, string>();
  for (const tag of [...live].toSorted()) {
    try {
      if (mode === "element") {
        throw new UnsupportedError("");
      }
      for (const [name, source] of emitTree(tag, input, context, written)) {
        written.set(name, source);
      }
    } catch (error) {
      if (!(error instanceof UnsupportedError)) {
        throw error;
      }
      if (error.message !== "") {
        warn(
          `<${tag}> uses ${error.message}: it works in Odoo as the element Jx built, not as an OWL component`,
        );
      }
      const file = elements.add(`/components/${tag}.js`);
      wrapped.set(
        tag,
        [
          "/** @odoo-module **/",
          "// Generated by @jxsuite/odoo from a Jx site: change the site, not this file.",
          'import { register } from "./jx";',
          'import { JxElement } from "./jx_element";',
          "",
          `export class ${pascal(tag)} extends JxElement {`,
          `    static tag = ${JSON.stringify(tag)};`,
          `    static src = ${JSON.stringify(`/${module}/${ELEMENTS}/${file}`)};`,
          "}",
          "",
          `register(${JSON.stringify(`${module}.${tag}`)}, ${pascal(tag)});`,
          "",
        ].join("\n"),
      );
    }
  }
  const files = new Map([[`${FOLDER}/jx.js`, runtimeSource(owl)]]);
  if (wrapped.size > 0) {
    files.set(`${FOLDER}/jx_element.js`, elementSource(owl));
  }
  for (const [tag, source] of [...written, ...wrapped]) {
    /* An element Jx built and an OWL component of the same tag never both exist: the wrapper is
		   named apart, because another component may still draw the OWL one. */
    files.set(`${FOLDER}/${wrapped.get(tag) === source ? `${tag}_element` : tag}.js`, source);
  }
  return { assets: [...files.keys()], files: new Map([...files, ...elements.files]) };
}
