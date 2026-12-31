/** Settings of this repository that fail silently when they are wrong. */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SERIES } from "../src/config.ts";
import { REPO } from "./site.ts";

const read = (file: string) => readFileSync(join(REPO, file), "utf8");

test("the lockfile is one Dependabot reads", () => {
  expect(read("bun.lock")).toMatch(/"lockfileVersion": 1,/u);
});

test("ci runs every Odoo series there is an export for", () => {
  const [, listed] = /series: \[(.*)\]/u.exec(read(".github/workflows/ci.yml"))!;
  expect(listed).toBe(SERIES.map((series) => `"${series}"`).join(", "));
});

test("the version is the one release-please last wrote", () => {
  const { version } = JSON.parse(read("package.json"));
  expect(JSON.parse(read(".release-please-manifest.json"))).toEqual({ ".": version });
});

test("npm's trusted publisher names a workflow that exists", () => {
  const [, file] = /npm trust github @jxsuite\/odoo --file (\S+)/u.exec(read("README.md"))!;
  expect(existsSync(join(REPO, ".github/workflows", file!))).toBe(true);
});
