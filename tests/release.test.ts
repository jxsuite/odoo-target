/** What a later version does to a site that is already in Odoo. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LEDGER_FILE, nextLedger, readLedger } from "../src/ledger.ts";
import { REPO, buildSite, change, exportSite, moduleOf, removeSite, textIn } from "./site.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    removeSite(root);
  }
});
const site = (edit?: (root: string) => void): string => {
  const root = buildSite(edit);
  roots.push(root);
  return root;
};
const css = (root: string) =>
  textIn(moduleOf(exportSite(root).modules, "20.0"), "static/src/css/site.css");
const cardClass = (text: string) => /\.(fx-card-\w+)-1 /u.exec(text)![1]!;

describe("a second release", () => {
  let first = "";
  let ledger = "";
  beforeAll(() => {
    first = site();
    ledger = JSON.stringify(nextLedger(readLedger(null), exportSite(first).classes));
  });

  test("restyles a component in place, so edited pages get the new look", () => {
    const next = site((root) => {
      change(root, "components/fx-card.json", '"red"', '"green"');
      writeFileSync(join(root, LEDGER_FILE), ledger);
    });
    const [before, after] = [css(first), css(next)];
    expect(cardClass(after)).toBe(cardClass(before));
    expect(after).toContain(`.${cardClass(before)}-1 { color: green }`);
    expect(after).not.toContain("color: red");
  });

  test("keeps the old rules when a component is built differently", () => {
    const next = site((root) => {
      change(root, "components/fx-card.json", '"children": [', '"children": [{ "tagName": "hr" },');
      writeFileSync(join(root, LEDGER_FILE), ledger);
    });
    const [before, after] = [css(first), css(next)];
    expect(cardClass(after)).not.toBe(cardClass(before));
    expect(after.split("Kept for pages edited in Odoo")[1]).toContain(
      `.${cardClass(before)}-1 { color: red }`,
    );
  });
});

test("the command numbers releases, and an export makes none", () => {
  const root = site();
  const run = (...args: string[]) =>
    spawnSync(
      "bun",
      ["-e", `import { main } from "${REPO}/src/cli.ts"; main(${JSON.stringify(args)})`],
      {
        cwd: root,
        encoding: "utf8",
      },
    );
  const version = () =>
    /\d+\.0\.1\.0\.\d+/u.exec(
      readFileSync(join(root, "odoo/20.0/theme_fixture/__manifest__.py"), "utf8"),
    )![0];
  expect(run("export", ".", "--no-build").status).toBe(0);
  expect(existsSync(join(root, LEDGER_FILE))).toBe(false);
  expect(version()).toBe("20.0.1.0.0");
  expect(run("release", ".", "--no-build").status).toBe(0);
  expect(run("release", ".").status).toBe(0);
  expect(version()).toBe("20.0.1.0.2");
  expect(run("export", ".", "--no-build").status).toBe(0);
  expect(version()).toBe("20.0.1.0.2");
  const wrong = run("export", ".", "--no-build", "--series", "17.0");
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain("17.0");
});
