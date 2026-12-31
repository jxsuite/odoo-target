/** `jx-odoo`: build the site, export it, and number the releases. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SERIES, normalizeOdooConfig } from "./config.ts";
import type { OdooSection } from "./config.ts";
import { exportOdooModules } from "./export.ts";
import { LEDGER_FILE, nextLedger, writeLedger } from "./ledger.ts";
import { readProjectConfig } from "./project.ts";
import { zipModule } from "./zip.ts";

const USAGE = `Usage: jx-odoo <command> [project folder] [options]

Commands:
  export    Write the module with the number of the last release
  release   The same with the next number, recording it in ${LEDGER_FILE}

Options:
  --no-build        Export the site as last built instead of building it first
  --series <list>   Odoo series, comma separated (${SERIES.join(", ")})
  --mode <mode>     theme or module
  --out <folder>    Where to write, from the project folder
  --help
`;

export function run(argv: string[]): number {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: argv,
    options: {
      help: { type: "boolean" },
      mode: { type: "string" },
      "no-build": { type: "boolean" },
      out: { type: "string" },
      series: { type: "string" },
    },
  });
  const [command, folder = "."] = positionals;
  if (values.help || (command !== "export" && command !== "release")) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }
  const root = resolve(folder);
  const projectConfig = readProjectConfig(root);
  const section = (projectConfig.odoo ?? {}) as OdooSection;
  const odoo = normalizeOdooConfig(
    {
      ...section,
      ...(values.series ? { series: values.series.split(",") } : {}),
      ...(values.mode ? { mode: values.mode } : {}),
      ...(values.out ? { outDir: values.out } : {}),
    },
    projectConfig.name,
  );
  if (projectConfig.odoo === undefined) {
    throw new Error('the project has no "odoo" section: add one with a "module" name');
  }
  if (!values["no-build"]) {
    const jx = join(root, "node_modules/.bin/jx");
    if (!existsSync(jx)) {
      throw new Error(`${root} has no jx installed: install its packages, or pass --no-build`);
    }
    const built = spawnSync(jx, ["build"], { cwd: root, stdio: "inherit" });
    if (built.status !== 0) {
      throw new Error("jx build failed, so nothing was exported");
    }
  }

  const first = exportOdooModules({ odoo, projectConfig, root });
  const releasing = command === "release";
  const next = nextLedger(first.ledger, first.classes);
  const result = releasing
    ? exportOdooModules({ odoo, projectConfig, release: next.release, root })
    : first;
  const out = resolve(root, odoo.outDir);
  for (const { files, module, series, version } of result.modules) {
    const target = join(out, series, module);
    /* Only this module's own folder: a file a release dropped must not linger in it. */
    rmSync(target, { force: true, recursive: true });
    for (const [path, content] of files) {
      mkdirSync(dirname(join(target, path)), { recursive: true });
      writeFileSync(join(target, path), content);
    }
    const zip = join(out, series, `${module}.zip`);
    const bytes = zipModule(module, files);
    writeFileSync(zip, bytes);
    if (bytes.length > UPLOAD_LIMIT) {
      console.warn(
        `warning: ${zip} is larger than the 128 MB Odoo accepts as an upload. Raise its web.max_file_upload_size setting, or put the folder in its addons path`,
      );
    }
    console.log(`${module} ${version}\n  ${target}\n  ${zip}`);
  }
  if (releasing) {
    writeFileSync(join(root, LEDGER_FILE), writeLedger(next));
  }
  for (const warning of result.warnings) {
    console.warn(`warning: ${warning}`);
  }
  return 0;
}

/** What Odoo takes in one upload unless it is told otherwise. */
const UPLOAD_LIMIT = 128 * 1024 * 1024;

export function main(argv: string[]): void {
  try {
    process.exitCode = run(argv);
  } catch (error) {
    console.error(`jx-odoo: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
