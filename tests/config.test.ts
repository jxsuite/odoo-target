import { describe, expect, test } from "bun:test";
import { DEFAULTS, OdooConfigError, SERIES, normalizeOdooConfig } from "../src/config.ts";
import { matchesRoute } from "../src/export.ts";

describe("the odoo section", () => {
  test("needs only a module name", () => {
    const config = normalizeOdooConfig({ module: "acme" }, "Acme Inc");
    expect(config.module).toBe("theme_acme");
    expect(config.name).toBe("Acme Inc");
    expect(config.series).toEqual([...DEFAULTS.series]);
  });

  test("keeps the mode and Odoo's own prefix for themes in step", () => {
    expect(normalizeOdooConfig({ module: "theme_acme" }).module).toBe("theme_acme");
    expect(normalizeOdooConfig({ mode: "module", module: "acme" }).module).toBe("acme");
    expect(() => normalizeOdooConfig({ mode: "module", module: "theme_acme" })).toThrow(
      OdooConfigError,
    );
  });

  test.each([
    [undefined],
    [{}],
    [{ module: "Acme-Site" }],
    [{ module: "acme", version: "1.0.0" }],
    [{ module: "acme", series: ["17.0"] }],
    [{ module: "acme", series: [] }],
    [{ module: "acme", mode: "both" }],
    [{ islands: "react", module: "acme" }],
  ])("refuses %j", (section) => {
    expect(() => normalizeOdooConfig(section)).toThrow(OdooConfigError);
  });

  test("starts from the newest series", () => {
    expect(SERIES[0]).toBe("20.0");
  });
});

test("a route pattern has * for one segment and ** for any number", () => {
  expect(matchesRoute("/blog/one", "/blog/*")).toBe(true);
  expect(matchesRoute("/blog/one/two", "/blog/*")).toBe(false);
  expect(matchesRoute("/blog/one/two", "/blog/**")).toBe(true);
  expect(matchesRoute("/blog.html", "/blog?html")).toBe(false);
});
