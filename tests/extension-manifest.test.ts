/** What this package declares about itself has to be what it does. */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { DEFAULTS, SERIES, normalizeOdooConfig } from "../src/config.ts";

const ROOT = resolve(import.meta.dir, "..");
const require = createRequire(import.meta.url);
const json = (path: string): any => JSON.parse(readFileSync(path, "utf8"));
const manifest = json(join(ROOT, "jx-extension.json"));
const pkg = json(join(ROOT, "package.json"));
const fragment = json(join(ROOT, manifest.schemas.project));
const descriptor = json(join(ROOT, manifest.classes.Odoo));
const ajv = () => new Ajv2020({ allErrors: true, strict: false });

describe("the extension manifest", () => {
  test("is valid", () => {
    const schema = json(require.resolve("@jxsuite/schema/extension-manifest.schema.json"));
    expect(ajv().compile(schema)(manifest)).toBe(true);
  });

  test("is wired through package.json", () => {
    expect(manifest.name).toBe(pkg.name);
    expect(pkg.jx).toBe("./jx-extension.json");
    expect(pkg.exports["./Odoo.class.json"]).toBe(manifest.classes.Odoo);
    expect(existsSync(join(ROOT, pkg.bin["jx-odoo"]))).toBe(true);
  });

  test("names the JavaScript implementation, which Node loads from dist/", () => {
    expect(descriptor.$implementation).toBe("./odoo.js");
    expect(descriptor.project.key).toBe("odoo");
    expect(Object.keys(descriptor.$defs.methods)).toEqual(["projectData", "emit"]);
  });
});

describe("the project schema", () => {
  const section = fragment.properties.odoo;

  test("declares the defaults the exporter applies", () => {
    const declared = (schema: any): any =>
      schema.type === "object" && schema.properties
        ? Object.fromEntries(
            Object.entries(schema.properties)
              .map(([name, value]) => [name, declared(value)])
              .filter(([, value]) => value !== undefined),
          )
        : schema.default;
    const { module: _module, name: _name, ...applied } = normalizeOdooConfig({ module: "x" });
    expect(declared(section)).toEqual(applied);
  });

  test("offers the series the exporter writes", () => {
    expect(section.properties.series.items.enum).toEqual([...SERIES]);
    expect(section.properties.series.default).toEqual([...DEFAULTS.series]);
  });

  test("accepts the fixture and refuses a setting that does not exist", () => {
    const validate = ajv().compile(fragment);
    const project = json(join(ROOT, "tests/fixture/project.json"));
    expect(validate({ odoo: project.odoo })).toBe(true);
    expect(validate({ odoo: { module: "x", colour: "red" } })).toBe(false);
  });
});
