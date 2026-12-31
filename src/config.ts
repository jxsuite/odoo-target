/**
 * The `odoo` section of a project's configuration, with its defaults applied.
 *
 * The same defaults are declared in `schemas/project.fragment.schema.json`, which is what an editor
 * shows an author. `tests/extension-manifest.test.ts` compares the two, so neither can drift into
 * describing a setting the other does not honour.
 */

/** Odoo series this exporter writes for, newest first: the first is the reference. */
export const SERIES = ["20.0", "19.0", "18.0"] as const;
export type Series = (typeof SERIES)[number];

export interface OdooConfig {
  module: string;
  mode: "theme" | "module";
  name: string;
  version: string;
  summary: string;
  author: string;
  website: string;
  license: string;
  depends: string[];
  series: Series[];
  islands: "owl" | "element";
  chrome: boolean;
  snippets: boolean;
  tokens: { enabled: boolean; colors: Record<string, string> };
  menu: boolean;
  pages: { include: string[]; exclude: string[] };
  outDir: string;
  emit: boolean;
}

/** The section as an author writes it: only `module` is required. */
export type OdooSection = Partial<Omit<OdooConfig, "tokens" | "pages">> & {
  tokens?: Partial<OdooConfig["tokens"]>;
  pages?: Partial<OdooConfig["pages"]>;
};

export const DEFAULTS = {
  author: "",
  chrome: true,
  depends: [] as string[],
  emit: true,
  islands: "owl",
  license: "LGPL-3",
  menu: false,
  mode: "theme",
  outDir: "./odoo",
  pages: { exclude: [] as string[], include: [] as string[] },
  series: ["20.0"] as Series[],
  snippets: true,
  summary: "",
  tokens: { colors: {} as Record<string, string>, enabled: true },
  version: "1.0",
  website: "",
} as const;

export class OdooConfigError extends Error {
  override name = "OdooConfigError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate the section and fill in its defaults.
 *
 * The two mistakes refused here are the ones Odoo does not report itself: a module name it cannot
 * import, and a version with more parts than the loader expects, which marks the module
 * uninstallable without saying why.
 */
export function normalizeOdooConfig(section: unknown, projectName = ""): OdooConfig {
  if (!isRecord(section)) {
    throw new OdooConfigError('the project has no "odoo" section: add one with a "module" name');
  }
  const given = section as OdooSection;
  const mode = given.mode ?? DEFAULTS.mode;
  if (mode !== "theme" && mode !== "module") {
    throw new OdooConfigError(`odoo.mode is "${String(mode)}": use "theme" or "module"`);
  }
  if (typeof given.module !== "string" || !/^[a-z][a-z0-9_]*$/u.test(given.module)) {
    throw new OdooConfigError(
      `odoo.module is ${JSON.stringify(given.module)}: a module name is lowercase letters, digits and underscores, starting with a letter`,
    );
  }
  const bare = given.module.replace(/^theme_/u, "");
  /* Odoo decides what a theme is by this prefix alone, so the mode and the name cannot disagree. */
  const module = mode === "theme" ? `theme_${bare}` : given.module;
  if (mode === "module" && given.module.startsWith("theme_")) {
    throw new OdooConfigError(
      `odoo.module "${given.module}" starts with "theme_", which Odoo always loads as a theme: rename it, or set odoo.mode to "theme"`,
    );
  }
  const version = given.version ?? DEFAULTS.version;
  if (!/^\d+\.\d+$/u.test(version)) {
    throw new OdooConfigError(
      `odoo.version is "${version}": write two numbers, such as "1.0". The Odoo series and the release number are added around it`,
    );
  }
  const series = given.series ?? [...DEFAULTS.series];
  for (const entry of series) {
    if (!SERIES.includes(entry)) {
      throw new OdooConfigError(`odoo.series names "${entry}": use ${SERIES.join(", ")}`);
    }
  }
  if (series.length === 0) {
    throw new OdooConfigError("odoo.series is empty: name at least one Odoo series");
  }
  const islands = given.islands ?? DEFAULTS.islands;
  if (islands !== "owl" && islands !== "element") {
    throw new OdooConfigError(`odoo.islands is "${String(islands)}": use "owl" or "element"`);
  }
  return {
    author: given.author ?? DEFAULTS.author,
    chrome: given.chrome ?? DEFAULTS.chrome,
    depends: given.depends ?? [],
    emit: given.emit ?? DEFAULTS.emit,
    islands,
    license: given.license ?? DEFAULTS.license,
    menu: given.menu ?? DEFAULTS.menu,
    mode,
    module,
    name: given.name ?? (projectName || module),
    outDir: given.outDir ?? DEFAULTS.outDir,
    pages: { exclude: given.pages?.exclude ?? [], include: given.pages?.include ?? [] },
    series: [...new Set(series)],
    snippets: given.snippets ?? DEFAULTS.snippets,
    summary: given.summary ?? DEFAULTS.summary,
    tokens: {
      colors: given.tokens?.colors ?? {},
      enabled: given.tokens?.enabled ?? DEFAULTS.tokens.enabled,
    },
    version,
    website: given.website ?? DEFAULTS.website,
  };
}
