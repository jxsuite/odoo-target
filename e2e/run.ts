/**
 * Install two releases of the fixture site in a real Odoo, and check what a user would see.
 *
 *     bun e2e/run.ts <18.0|19.0|20.0>
 *
 * Needs Docker and Chrome (`CHROME` names its program where it is not in the usual place).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SERIES } from "../src/config.ts";
import type { Series } from "../src/config.ts";
import { REPO, buildSite, change, removeSite } from "../tests/site.ts";
import { compare, open, openBrowser, serveBuild } from "./browser.ts";

const series = process.argv[2] as Series;
if (!SERIES.includes(series)) {
  throw new Error(`name one Odoo series: ${SERIES.join(", ")}`);
}
const id = `jx-odoo-e2e-${series.split(".")[0]}-${process.pid}`;
const MODES = ["theme", "module"] as const;
type Mode = (typeof MODES)[number];
const moduleName = (mode: Mode) => (mode === "theme" ? "theme_fixture" : "fixture");
const PORTS: Record<Mode, number> = { module: 8070, theme: 8069 };

function run(command: string, args: string[], input = ""): string {
  const done = spawnSync(command, args, { encoding: "utf8", input, maxBuffer: 1 << 28 });
  if (done.status !== 0) {
    throw new Error(`${command} ${args.join(" ")}\n${done.stdout}\n${done.stderr}`.slice(-6000));
  }
  return done.stdout;
}
const docker = (...args: string[]) => run("docker", args);

let failed = 0;
function check(what: string, problems: string[]): void {
  console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${what}`);
  for (const problem of problems.slice(0, 12)) {
    console.log(`       ${problem}`);
  }
  failed += problems.length === 0 ? 0 : 1;
}
function same(what: string, found: unknown, wanted: unknown): void {
  const [is, should] = [JSON.stringify(found), JSON.stringify(wanted)];
  check(what, is === should ? [] : [`is ${is}, should be ${should}`]);
}

interface State {
  state: string;
  version: string;
  theme: string | null;
  pages: string[];
  edited: string[];
}

function shell(mode: Mode, settings: Record<string, string>): State {
  const env = Object.entries({ MODULE: moduleName(mode), ...settings });
  const out = run(
    "docker",
    [
      "exec",
      "-i",
      ...env.flatMap(([name, value]) => ["-e", `${name}=${value}`]),
      id,
      "/entrypoint.sh",
      "odoo",
      "shell",
      "-d",
      mode,
      "--no-http",
      "--log-level=error",
    ],
    `exec(open("/e2e/check.py").read())\n`,
  );
  const line = out.split("\n").find((text) => text.includes("RESULT "));
  if (line === undefined) {
    throw new Error(`the check said nothing:\n${out.slice(-4000)}`);
  }
  return JSON.parse(line.slice(line.indexOf("RESULT ") + 7)) as State;
}

const addresses = {} as Record<Mode, string>;
async function serve(): Promise<void> {
  for (const mode of MODES) {
    docker(
      "exec",
      "-d",
      id,
      "sh",
      "-c",
      `exec /entrypoint.sh odoo -d ${mode} --db-filter='^${mode}$' --http-port=${PORTS[mode]} --max-cron-threads=0 >/tmp/${mode}.log 2>&1`,
    );
    const port = docker("port", id, String(PORTS[mode])).trim().split("\n")[0]!;
    addresses[mode] = `http://${port}`;
  }
  for (const mode of MODES) {
    for (let tries = 0; ; tries += 1) {
      const answer = await fetch(`${addresses[mode]}/web/health`).catch(() => null);
      if (answer?.ok) {
        break;
      }
      if (tries === 240) {
        throw new Error(`Odoo did not start:\n${docker("exec", id, "cat", `/tmp/${mode}.log`)}`);
      }
      await Bun.sleep(250);
    }
  }
}

const site = buildSite();
const shared = join(site, ".e2e");
mkdirSync(shared);
copyFileSync(join(REPO, "e2e/check.py"), join(shared, "check.py"));

/** Release the site in both modes, and keep the zips where Odoo's container can read them. */
function release(number: number): void {
  for (const mode of MODES) {
    const command = mode === "theme" ? "release" : "export";
    run("node", [
      join(REPO, "bin/jx-odoo.js"),
      command,
      site,
      "--series",
      series,
      "--mode",
      mode,
      ...(mode === "theme" ? [] : ["--no-build"]),
    ]);
    copyFileSync(
      join(site, "odoo", series, `${moduleName(mode)}.zip`),
      join(shared, `${mode}-${number}.zip`),
    );
  }
}

const browser = await openBrowser();
const PAGES = ["/", "/about", "/live"];
try {
  release(1);
  docker("network", "create", id);
  const login = ["-e", "POSTGRES_USER=odoo", "-e", "POSTGRES_PASSWORD=odoo"];
  docker("run", "-d", "--name", `${id}-db`, "--network", id, ...login, "postgres:17");
  docker(
    "run",
    "-d",
    "--name",
    id,
    "--network",
    id,
    "-e",
    `HOST=${id}-db`,
    "-v",
    `${shared}:/e2e:ro`,
    "-p",
    "127.0.0.1::8069",
    "-p",
    "127.0.0.1::8070",
    `odoo:${series.split(".")[0]}`,
    "sleep",
    "infinity",
  );
  /* The first connection waits for Postgres, so the databases are made one after the other. */
  docker(
    "exec",
    id,
    "/entrypoint.sh",
    "odoo",
    "-d",
    "theme",
    "-i",
    "website,base_import_module",
    ...(series === "18.0" ? ["--without-demo=all"] : []),
    "--stop-after-init",
    "--no-http",
    "--log-level=error",
  );
  docker("exec", `${id}-db`, "createdb", "-U", "odoo", "-T", "theme", "module");
  const files = "/var/lib/odoo/filestore";
  docker("exec", id, "sh", "-c", `[ ! -d ${files}/theme ] || cp -r ${files}/theme ${files}/module`);

  for (const mode of MODES) {
    const first = shell(mode, { ZIP: `/e2e/${mode}-1.zip` });
    same(
      `${mode}: release 1 installs`,
      [first.state, first.version],
      ["installed", `${series}.1.0.1`],
    );
    same(`${mode}: the theme is applied`, first.theme, mode === "theme" ? "theme_fixture" : null);
    same(`${mode}: importing marks nothing as edited`, first.edited, []);
  }
  await serve();
  const built = serveBuild(join(site, "dist"));
  for (const mode of MODES) {
    for (const path of PAGES) {
      check(
        `${mode}: ${path} looks as built`,
        await compare(browser, `http://127.0.0.1:${built.port}${path}`, addresses[mode] + path),
      );
    }
    const { errors, page } = await open(browser, `${addresses[mode]}/`);
    const button = page.locator("fx-counter button");
    await button.click();
    await button.click();
    await page.waitForTimeout(100);
    same(`${mode}: a live component answers`, await button.textContent(), "Clicks & <taps>: 2");
    check(`${mode}: without errors`, errors);
    await page.close();
  }
  await built.stop(true);

  /* Release 2 changes a page, the look and the wording of a component, and drops a page. */
  change(site, "components/fx-card.json", '"red"', '"green"');
  change(site, "components/fx-card.json", "A card", "A newer card");
  change(site, "pages/about.json", '"textContent": "About"', '"textContent": "About, again"');
  rmSync(join(site, "pages/live.json"));
  rmSync(join(site, "dist"), { force: true, recursive: true });
  release(2);
  for (const mode of MODES) {
    const wanted = ["oe_structure_jx_base_header", "page_about"];
    same(`${mode}: edits are marked`, shell(mode, { EDIT: "1" }).edited, wanted);
    const second = shell(mode, { ZIP: `/e2e/${mode}-2.zip` });
    same(`${mode}: release 2 installs`, second.version, `${series}.1.0.2`);
    same(`${mode}: only the edits are marked`, second.edited, wanted);
    const pages = PAGES.map((path) => second.pages.includes(path));
    same(`${mode}: the dropped page is gone, the others stay`, pages, [true, true, false]);

    const home = await open(browser, `${addresses[mode]}/`);
    const card = home.page.locator("fx-card");
    same(
      `${mode}: an unedited page is updated`,
      await card.locator("h2").textContent(),
      "A newer card",
    );
    const color = await card.locator("strong").evaluate((node) => getComputedStyle(node).color);
    same(`${mode}: and restyled`, color, "rgb(0, 128, 0)");
    const link = home.page.locator("fx-nav a").first();
    same(`${mode}: an edited header is kept`, await link.textContent(), "Edited link");
    const about = await open(browser, `${addresses[mode]}/about`);
    const title = about.page.locator("#wrap h2");
    same(`${mode}: an edited page is kept`, await title.textContent(), "Edited in Odoo");
    check(`${mode}: without errors after the update`, [...home.errors, ...about.errors]);
    await Promise.all([home.page.close(), about.page.close()]);

    const log = docker("exec", id, "cat", `/tmp/${mode}.log`).split("\n");
    check(
      `${mode}: a clean log`,
      log.filter((line) => / (?:ERROR|CRITICAL) /u.test(line)),
    );
  }
} finally {
  await browser.close();
  spawnSync("docker", ["rm", "-f", "-v", id, `${id}-db`]);
  spawnSync("docker", ["network", "rm", id]);
  removeSite(site);
}
console.log(failed === 0 ? `\nOdoo ${series}: all well` : `\nOdoo ${series}: ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
