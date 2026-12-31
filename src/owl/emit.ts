/** A Jx component as an OWL one, from its definition. */
import { compileExpression, isMutating } from "@jxsuite/runtime/expression";
import { cssPropertyName, isNestedSelectorKey } from "@jxsuite/runtime/css";
import { reflectedAttribute } from "@jxsuite/runtime/dom-properties";
import { canonicalMapRef, refAccessor, refReader, refSegments } from "@jxsuite/runtime/pointer";
import { compileStatements } from "@jxsuite/runtime/statements";
import {
  classifyFunctionEntries,
  declaresParameters,
  handlerParamNames,
} from "@jxsuite/schema/function-role";
import {
  hasStructuredBody,
  isExpressionDef,
  isFunctionDef,
  isJsonObject,
  isMappedArray,
  isNamedFormulaDef,
  isPureTypeDef,
  isRef,
  isString,
  templateExpressions,
} from "@jxsuite/schema/guards";
import type { JxDocument, JxElement, JxMappedArray } from "@jxsuite/schema/types";
import { mapStrings } from "../content.ts";
import type { JsonValue } from "../content.ts";
import { el, isBlank, parseHtml } from "../html.ts";
import type { El, Node } from "../html.ts";
import { pascal } from "../names.ts";
import { styledNodes } from "../project.ts";
import { toOwlXml } from "../xml.ts";
import { hostRef, slotDirective } from "./runtime.ts";
import type { Owl } from "./runtime.ts";

/** Raised for a feature OWL has no counterpart for here; the component is then shipped as built. */
export class UnsupportedError extends Error {
  override name = "UnsupportedError";
}

export interface EmitContext {
  owl: Owl;
  module: string;
  components: ReadonlyMap<string, JxDocument>;
  /** A literal string from the site: an address in it is moved to where the file now is. */
  value: (text: string) => string;
  /** An attribute's literal value, whose name says what kind of address it is. */
  attribute: (tag: string, name: string, value: string) => string;
  componentClass: (tag: string, n: number) => string;
}

const ROOT_KEYS = new Set([
  "$comment",
  "$elements",
  "$id",
  "$schema",
  "attributes",
  "children",
  "className",
  "description",
  "id",
  "state",
  "style",
  "tagName",
  "textContent",
  "title",
]);
const NODE_KEYS = new Set([
  "$comment",
  "$elements",
  "$id",
  "$props",
  "$switch",
  "attributes",
  "cases",
  "children",
  "className",
  "description",
  "id",
  "innerHTML",
  "slot",
  "style",
  "tagName",
  "textContent",
]);

/** Where an expression stands: the variable a repeater's row is held in, or none. */
type Row = string | null;

type Value = unknown;

export interface EmittedComponent {
  source: string;
  /** Components it draws, which have to be exported as OWL too. */
  uses: string[];
}

function isSingle(template: string): boolean {
  const found = templateExpressions(template);
  return found.length === 1 && found[0]!.start === 0 && found[0]!.end === template.length;
}

/** A template string as a JavaScript expression; alone in its string, an expression keeps its type. */
function templateSource(template: string): string {
  if (isSingle(template)) {
    return `(${templateExpressions(template)[0]!.expr})`;
  }
  return `\`${template}\``;
}

export function readRef(written: string): string {
  const ref = canonicalMapRef(written);
  const from = (scheme: string, base: string) =>
    ref.startsWith(scheme) ? refReader(base, ref.slice(scheme.length)) : null;
  if (ref.startsWith("$map/")) {
    const [head = "", ...rest] = refSegments(ref.slice("$map/".length));
    return rest.reduce((source, key) => `${source}?.[${JSON.stringify(key)}]`, head);
  }
  return (
    from("#/state/", "state") ??
    from("parent#/", "state") ??
    from("window#/", "window") ??
    from("document#/", "document") ??
    refReader("state", ref)
  );
}

const json = (value: Value) => JSON.stringify(value);

function indent(text: string, by: string): string {
  return text
    .split("\n")
    .map((line) => (line.trim() === "" ? "" : by + line))
    .join("\n");
}

class Emitter {
  readonly #doc: JxDocument;
  readonly #context: EmitContext;
  readonly #tag: string;
  readonly #methods: string[] = [];
  readonly #handles = new Map<unknown, number>();
  readonly uses = new Set<string>();
  #count = 0;
  #rows = 0;

  constructor(tag: string, doc: JxDocument, context: EmitContext) {
    this.#doc = doc;
    this.#context = context;
    this.#tag = tag;
    for (const [index, { node }] of styledNodes(doc).entries()) {
      this.#handles.set(node, index);
    }
  }

  /** Add a method that answers `source`, and return the template expression that calls it. */
  #read(source: string, row: Row, what: string): string {
    this.#count += 1;
    const name = `${what}${this.#count}`;
    this.#methods.push(this.#method(name, row === null ? "" : "$map", `return ${source};`, row));
    return `this.${name}(${row ?? ""})`;
  }

  #method(name: string, params: string, body: string, row: Row): string {
    const names =
      row === null ? "" : "const { item, index } = $map, _item = item, _index = index;\n";
    const state = "const { state } = this;\n";
    return `${name}(${params}) {\n${indent(`${/\bstate\b/u.test(body) ? state : ""}${/\b_?(?:item|index)\b/u.test(body) ? names : ""}${body}`, "    ")}\n}`;
  }

  /** What a definition's value is: fixed text, or an expression read on every render. */
  #value(value: Value): { fixed: unknown } | { source: string } {
    if (isRef(value) && value.$ref !== "") {
      return { source: readRef(value.$ref) };
    }
    if (isExpressionDef(value)) {
      return { source: this.#expression(value.$expression) };
    }
    return isString(value) && value.includes("${")
      ? { source: templateSource(value) }
      : { fixed: value };
  }

  #expression(node: Parameters<typeof compileExpression>[0]): string {
    return compileExpression(node, { eventParam: "event", statePrefix: "state" });
  }

  /* ── State ───────────────────────────────────────────────────────────────────────────────── */

  #define(): { body: string; derived: string[] } {
    const lines: string[] = [];
    const derived: string[] = [];
    const roles = classifyFunctionEntries(this.#doc);
    const at = (key: string) => refAccessor("raw", key.replaceAll("~", "~0").replaceAll("/", "~1"));
    const getter = (key: string, body: string) => {
      derived.push(key);
      lines.push(
        `Object.defineProperty(raw, ${json(key)}, {\n    configurable: true,\n    enumerable: true,\n    get: () => {\n${indent(body, "        ")}\n    },\n});`,
      );
    };
    for (const [key, def] of Object.entries(this.#doc.state ?? {}) as [string, Value][]) {
      if (isExpressionDef(def)) {
        if (isNamedFormulaDef(def)) {
          throw new UnsupportedError(`the formula "${key}"`);
        }
        const source = this.#expression(def.$expression);
        if (isMutating(def.$expression.operator)) {
          lines.push(`${at(key)} = this.method((state, event) => { ${source}; });`);
        } else {
          getter(key, `return ${source};`);
        }
      } else if (isFunctionDef(def)) {
        if (def.$src) {
          throw new UnsupportedError(`"${key}", which comes from ${def.$src}`);
        }
        const async = hasStructuredBody(def) ? "async " : "";
        const body = hasStructuredBody(def) ? this.#statements(def.body) : (def.body ?? "");
        if (roles.get(key) === "computed") {
          getter(key, String(body));
        } else {
          const params = hasStructuredBody(def) ? ["state", "event"] : handlerParamNames(def);
          if (hasStructuredBody(def) && (def.parameters?.length ?? 0) > 0) {
            throw new UnsupportedError(`"${key}", a function of statements with parameters`);
          }
          lines.push(
            `${at(key)} = this.method(${async}function (${params.join(", ")}) {\n${indent(String(body), "    ")}\n});`,
          );
        }
      } else if (isString(def) && def.includes("${")) {
        getter(key, `return ${templateSource(def)};`);
      } else if (isJsonObject(def) && "$prototype" in def) {
        throw new UnsupportedError(`"${key}", which is a ${String(def.$prototype)}`);
      } else if (isJsonObject(def) && "default" in def) {
        lines.push(`${at(key)} = ${this.#literal(def.default)};`);
      } else if (!isPureTypeDef(def)) {
        lines.push(`${at(key)} = ${this.#literal(def)};`);
      }
    }
    return { body: lines.join("\n"), derived };
  }

  #literal(value: Value): string {
    return JSON.stringify(mapStrings(value as JsonValue, this.#context.value), null, 4);
  }

  #statements(body: Parameters<typeof compileStatements>[0]): string {
    return compileStatements(body, {
      dispatchTarget: "this",
      eventParam: "event",
      statePrefix: "state",
    });
  }

  #handler(name: string, value: Value, row: Row): [string, string] | null {
    let body: string;
    let async = "";
    if (isRef(value) && value.$ref !== "") {
      const ref = canonicalMapRef(value.$ref);
      const callee = ref.startsWith("#/state/")
        ? refAccessor("state", ref.slice("#/state/".length))
        : readRef(value.$ref);
      body = `${callee}(state, event);`;
    } else if (isExpressionDef(value)) {
      body = `${this.#expression(value.$expression)};`;
    } else if (isFunctionDef(value)) {
      if (value.$src) {
        throw new UnsupportedError(`a handler from ${value.$src}`);
      }
      if (hasStructuredBody(value)) {
        async = "async ";
        body = compileStatements(value.body, {
          dispatchTarget: "event.currentTarget",
          eventParam: "event",
          statePrefix: "state",
        });
      } else {
        const code = isString(value.body) ? value.body : "";
        body = declaresParameters(value)
          ? `((${handlerParamNames(value).join(", ")}) => {\n${indent(code, "    ")}\n})(state, event);`
          : code;
      }
    } else {
      return null;
    }
    this.#count += 1;
    const method = `on${pascal(name.slice(2))}${this.#count}`;
    const publish = row === null ? "" : "this.raw.$map = $map;\n";
    const params = row === null ? "event" : "event, $map";
    this.#methods.push(async + this.#method(method, params, publish + body, row));
    const call = row === null ? "event" : `event, ${row}`;
    return [`t-on-${name.slice(2).toLowerCase()}`, `(event) => this.${method}(${call})`];
  }

  /* ── Elements ────────────────────────────────────────────────────────────────────────────── */

  /** The dynamic declarations of a style, which the build leaves to the element's own attribute. */
  #style(style: Value): string | null {
    if (!isJsonObject(style)) {
      return null;
    }
    const parts = Object.entries(style).flatMap(([name, value]) => {
      if (isNestedSelectorKey(name) || !isString(value) || !value.includes("${")) {
        return [];
      }
      const property = json(`${cssPropertyName(name)}: `);
      return [`${property} + ${templateSource(value)}`];
    });
    return parts.length === 0 ? null : parts.join(' + "; " + ');
  }

  #class(
    node: Record<string, Value>,
    handled: unknown,
  ): { fixed: string } | { source: string } | null {
    const attributes = isJsonObject(node.attributes) ? node.attributes : {};
    const author = this.#value(node.className ?? attributes.class ?? "");
    const n = this.#handles.get(handled);
    const handle = n === undefined ? "" : this.#context.componentClass(this.#tag, n);
    if ("source" in author) {
      return { source: `[${author.source} ?? "", ${json(handle)}].join(" ").trim()` };
    }
    const fixed = [String(author.fixed ?? ""), handle].filter(Boolean).join(" ");
    return fixed === "" ? null : { fixed };
  }

  #attributes(node: Record<string, Value>, tag: string, row: Row): Record<string, string> {
    const out: Record<string, string> = {};
    const set = (name: string, value: Value, always = false) => {
      const read = this.#value(value);
      if ("source" in read) {
        const source = always ? read.source : `attr(${json(name)}, ${read.source})`;
        out[`t-att-${name}`] = this.#read(source, row, "attr");
        return;
      }
      const { fixed } = read;
      if (typeof fixed === "boolean") {
        if (name.startsWith("aria-") || /^(?:contenteditable|draggable|spellcheck)$/u.test(name)) {
          out[name] = String(fixed);
        } else if (fixed) {
          out[name] = "";
        }
      } else if (fixed !== null && fixed !== undefined && typeof fixed !== "object") {
        out[name] = this.#context.attribute(tag, name, String(fixed));
      }
    };
    for (const [name, value] of Object.entries(
      isJsonObject(node.attributes) ? node.attributes : {},
    )) {
      if (name !== "class" && name !== "srcset" && name !== "sizes") {
        set(name, value);
      }
    }
    if (node.id !== undefined) {
      set("id", node.id);
    }
    const classes = this.#class(node, node);
    if (classes !== null && "fixed" in classes) {
      out.class = classes.fixed;
    } else if (classes !== null) {
      out["t-att-class"] = this.#read(classes.source, row, "class");
    }
    for (const [name, value] of Object.entries(node)) {
      if (NODE_KEYS.has(name) || name.startsWith("on")) {
        continue;
      }
      const reflected = reflectedAttribute(tag, name);
      if (name.startsWith("$") || reflected === null) {
        throw new UnsupportedError(`"${name}" on a <${tag}>`);
      }
      /* OWL sets these on the element itself, which is what a form control needs. */
      set(reflected.attribute, value, reflected.live === true);
    }
    const style = this.#style(node.style);
    if (style !== null) {
      out["t-att-style"] = this.#read(style, row, "style");
    }
    for (const [name, value] of Object.entries(node)) {
      const handler = name.startsWith("on") ? this.#handler(name, value, row) : null;
      if (handler !== null) {
        const [event, run] = handler;
        out[event] = run;
      }
    }
    return out;
  }

  #text(value: Value, row: Row): Node[] {
    const read = this.#value(value);
    if ("fixed" in read) {
      return read.fixed === null || read.fixed === undefined ? [] : [String(read.fixed)];
    }
    return [el("t", { "t-out": this.#read(`${read.source} ?? ""`, row, "text") })];
  }

  #content(node: Record<string, Value>, row: Row): Node[] {
    if (node.$switch) {
      const { source } = this.#value(node.$switch) as { source?: string };
      if (source === undefined) {
        throw new UnsupportedError("a $switch on a fixed value");
      }
      const on = this.#read(`String(${source})`, row, "case");
      let first = true;
      return Object.entries((node.cases ?? {}) as Record<string, Value>).flatMap(([key, child]) => {
        if (!child) {
          return [];
        }
        if (isRef(child)) {
          throw new UnsupportedError(`a $switch case in a file of its own (${child.$ref})`);
        }
        const test = first ? "t-if" : "t-elif";
        first = false;
        /* A key is author text inside an expression inside an attribute, so it is spelled out as a
				   JavaScript string and never as a bare word. */
        return [el("t", { [test]: `${on} === ${json(key)}` }, this.#child(child, row))];
      });
    }
    if (node.textContent !== undefined) {
      return this.#text(node.textContent, row);
    }
    if (isString(node.innerHTML)) {
      if (!node.innerHTML.includes("${")) {
        return parseHtml(node.innerHTML).filter((child) => !isBlank(child) || isString(child));
      }
      const html = `this.html(${templateSource(node.innerHTML)})`;
      return [el("t", { "t-out": this.#read(html, row, "html") })];
    }
    if (node.innerHTML !== undefined) {
      throw new UnsupportedError("innerHTML that is not text");
    }
    return this.#children(node.children, row);
  }

  #children(children: Value, row: Row): Node[] {
    const list = Array.isArray(children) ? children : children ? [children] : [];
    return list.flatMap((child) => this.#child(child, row));
  }

  #child(child: Value, row: Row): Node[] {
    if (isMappedArray(child)) {
      return this.#repeater(child, row);
    }
    return isJsonObject(child)
      ? this.#element(child as Record<string, Value>, row)
      : this.#text(child, row);
  }

  #repeater(def: JxMappedArray, row: Row): Node[] {
    if (!def.map) {
      return [];
    }
    const read = this.#value(def.items);
    const items = "source" in read ? read.source : this.#literal(read.fixed ?? []);
    const callable = (value: Value) => (isRef(value) ? readRef(value.$ref) : "undefined");
    const pointer = isRef(def.key) ? canonicalMapRef(def.key.$ref) : null;
    const path =
      pointer === "$map/item"
        ? []
        : pointer?.startsWith("$map/item/")
          ? refSegments(pointer.slice("$map/item/".length))
          : null;
    const list = this.#read(
      `rows(${items}, ${callable(def.filter)}, ${callable(def.sort)}, ${json(path)})`,
      row,
      "rows",
    );
    this.#rows += 1;
    const name = `row${this.#rows}`;
    return [
      el(
        "t",
        { "t-foreach": list, "t-as": name, "t-key": `${name}.key` },
        this.#child(def.map, name),
      ),
    ];
  }

  #element(node: Record<string, Value>, row: Row): Node[] {
    const tag = node.tagName ?? "div";
    if (!isString(tag) || !/^[a-z][\w.-]*$/iu.test(tag)) {
      throw new UnsupportedError("an element whose tag is chosen by an expression");
    }
    if (tag === "slot") {
      return this.#slot(node, row);
    }
    if (tag.includes("-")) {
      return this.#instance(tag, node, row);
    }
    return [el(tag, this.#attributes(node, tag, row), this.#content(node, row))];
  }

  #slotName(name: string): string {
    return name === "" ? "default" : `slot_${name.replaceAll(/\W/gu, "_")}`;
  }

  #slot(node: Record<string, Value>, row: Row): Node[] {
    const attributes = isJsonObject(node.attributes) ? node.attributes : {};
    const name = attributes.name ?? "";
    if (!isString(name) || name.includes("${")) {
      throw new UnsupportedError("a slot whose name changes");
    }
    const given = `this.slotted(${json(name)})`;
    return [
      el("t", { "t-if": given, "t-out": given }),
      el("t", { "t-else": "" }, [
        el(
          "t",
          { [slotDirective(this.#context.owl)]: this.#slotName(name) },
          this.#children(node.children, row),
        ),
      ]),
    ];
  }

  /** Another component inside this one. */
  #instance(tag: string, node: Record<string, Value>, row: Row): Node[] {
    if (!this.#context.components.has(tag)) {
      throw new UnsupportedError(`<${tag}>, which is not one of the project's components`);
    }
    const allowed = new Set(
      [...NODE_KEYS].filter((key) => key !== "$switch" && key !== "innerHTML"),
    );
    const odd = Object.keys(node).find((key) => !allowed.has(key));
    if (odd !== undefined) {
      throw new UnsupportedError(`"${odd}" on a <${tag}>`);
    }
    this.uses.add(tag);
    const source = (value: Value): string => {
      const read = this.#value(value);
      return "source" in read ? read.source : this.#literal(read.fixed);
    };
    const props = Object.entries(isJsonObject(node.$props) ? node.$props : {}).map(
      ([name, value]) => `${json(name)}: ${source(value)}`,
    );
    const attrs = Object.entries(isJsonObject(node.attributes) ? node.attributes : {})
      .filter(([name]) => name !== "class" && name !== "slot")
      .map(([name, value]) => `${json(name)}: attr(${json(name)}, ${source(value)})`);
    if (node.id !== undefined) {
      attrs.push(`"id": ${source(node.id)}`);
    }
    const classes = this.#class(node, node);
    if (classes !== null) {
      attrs.push(`"class": ${"fixed" in classes ? json(classes.fixed) : classes.source}`);
    }
    const style = this.#style(node.style);
    if (style !== null) {
      attrs.push(`"style": ${style}`);
    }
    if (attrs.length > 0) {
      props.push(`jxAttrs: { ${attrs.join(", ")} }`);
    }
    const slots = new Map<string, Node[]>();
    const children =
      node.textContent === undefined
        ? Array.isArray(node.children)
          ? node.children
          : node.children
            ? [node.children]
            : []
        : [node.textContent];
    for (const child of children as Value[]) {
      const own =
        isJsonObject(child) && !isMappedArray(child) ? (child as Record<string, Value>) : null;
      const named =
        own && isJsonObject(own.attributes) && isString(own.attributes.slot)
          ? own.attributes.slot
          : own?.slot;
      const name = this.#slotName(isString(named) ? named : "");
      slots.set(name, [...(slots.get(name) ?? []), ...this.#child(child, row)]);
    }
    return [
      el(
        pascal(tag),
        props.length > 0
          ? { "t-props": this.#read(`({ ${props.join(", ")} })`, row, "props") }
          : {},
        [...slots].map(([name, nodes]) => el("t", { "t-set-slot": name }, nodes)),
      ),
    ];
  }

  /* ── The whole component ─────────────────────────────────────────────────────────────────── */

  emit(): string {
    const doc = this.#doc as unknown as Record<string, Value>;
    const odd = Object.keys(doc).find((key) => !ROOT_KEYS.has(key) && !/^on[a-z]/u.test(key));
    if (odd !== undefined) {
      throw new UnsupportedError(`"${odd}" on the component itself`);
    }
    const { body, derived } = this.#define();
    const own = Object.entries(isJsonObject(doc.attributes) ? doc.attributes : {})
      .filter(([name]) => name !== "class")
      .map(([name, value]) => {
        const read = this.#value(value);
        return `${json(name)}: attr(${json(name)}, ${"source" in read ? read.source : json(read.fixed)})`;
      });
    const classes = this.#class(doc, null);
    if (classes !== null) {
      own.push(`class: ${"fixed" in classes ? json(classes.fixed) : classes.source}`);
    }
    const style = this.#style(doc.style);
    if (style !== null) {
      own.push(`style: ${style}`);
    }
    const root: Record<string, string> = {
      "t-ref": hostRef(this.#context.owl),
      "t-att": this.#read(`this.hostAttributes({ ${own.join(", ")} })`, null, "host"),
    };
    for (const [name, value] of Object.entries(doc)) {
      const handler = /^on[a-z]/u.test(name) ? this.#handler(name, value, null) : null;
      if (handler !== null) {
        const [event, run] = handler;
        root[event] = run;
      }
    }
    const content =
      doc.textContent !== undefined && !Array.isArray(doc.children)
        ? this.#text(doc.textContent, null)
        : this.#children(doc.children, null);
    const template = toOwlXml(el(this.#tag, root, content));
    const name = pascal(this.#tag);
    const uses = [...this.uses].toSorted();
    const methods = [`define(raw, state) {\n${indent(body, "    ")}\n}`, ...this.#methods];
    return [
      "/** @odoo-module **/",
      "// Generated by @jxsuite/odoo from a Jx site: change the site, not this file.",
      'import { xml } from "@odoo/owl";',
      'import { attr, JxComponent, register, rows } from "./jx";',
      ...uses.map((tag) => `import { ${pascal(tag)} } from "./${tag}";`),
      "",
      `export class ${name} extends JxComponent {`,
      /* The template is the inside of a JavaScript template literal, read raw. */
      `    static template = xml\`${template.replaceAll("`", "&#96;").replaceAll("${", "&#36;{")}\`;`,
      `    static components = { ${uses.map((tag) => pascal(tag)).join(", ")} };`,
      `    static derived = ${json(derived)};`,
      "",
      methods.map((method) => indent(method, "    ")).join("\n\n"),
      "}",
      "",
      `register(${json(`${this.#context.module}.${this.#tag}`)}, ${name});`,
      "",
    ].join("\n");
  }
}

export function emitComponent(
  tag: string,
  doc: JxDocument,
  context: EmitContext,
): EmittedComponent {
  const emitter = new Emitter(tag, doc, context);
  const source = emitter.emit();
  return { source, uses: [...emitter.uses] };
}

export type { El, JxElement };
