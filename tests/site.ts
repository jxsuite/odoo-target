/** The fixture site, built by the real Jx compiler, and exports of it. */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { normalizeOdooConfig } from "../src/config.ts";
import type { OdooSection, Series } from "../src/config.ts";
import { exportOdooModules } from "../src/export.ts";
import type { ExportedModule } from "../src/export.ts";
import { readProjectConfig } from "../src/project.ts";

export const REPO = resolve(import.meta.dir, "..");

export function buildSite(edit: (root: string) => void = () => {}): string {
  const root = mkdtempSync(join(tmpdir(), "jx-odoo-"));
  cpSync(join(import.meta.dir, "fixture"), root, { recursive: true });
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  edit(root);
  const built = spawnSync(join(REPO, "node_modules/.bin/jx"), ["build"], { cwd: root });
  if (built.status !== 0) {
    throw new Error(`jx build failed: ${built.stderr.toString()}`);
  }
  return root;
}

export function removeSite(root: string): void {
  rmSync(root, { force: true, recursive: true });
}

/** Replace text in one of the site's files. */
export function change(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, "utf8");
  if (!text.includes(from)) {
    throw new Error(`${file} does not hold ${from}`);
  }
  writeFileSync(path, text.replaceAll(from, to));
}

export function exportSite(root: string, section: OdooSection = {}) {
  const projectConfig = readProjectConfig(root);
  const odoo = normalizeOdooConfig(
    { ...(projectConfig.odoo as OdooSection), ...section },
    projectConfig.name,
  );
  return exportOdooModules({ odoo, projectConfig, root });
}

export function moduleOf(modules: ExportedModule[], series: Series): ExportedModule {
  return modules.find((module) => module.series === series)!;
}

export function textIn({ files }: ExportedModule, path: string): string {
  const content = files.get(path);
  if (typeof content !== "string") {
    throw new TypeError(
      `${path} is not a text file of the module: ${[...files.keys()].join(", ")}`,
    );
  }
  return content;
}
