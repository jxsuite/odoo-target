/** A module as the zip Odoo's import dialog takes. */
import { zipSync } from "fflate";
import type { Zippable } from "fflate";

export type Files = ReadonlyMap<string, string | Uint8Array>;

/** The same files always make the same bytes, so a rebuild with no change shows none. */
export function zipModule(module: string, files: Files): Uint8Array {
  const entries: Zippable = {};
  const encoder = new TextEncoder();
  for (const [path, content] of [...files].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    entries[`${module}/${path}`] = [
      typeof content === "string" ? encoder.encode(content) : content,
      { mtime: new Date(1980, 0, 1), os: 3, attrs: 0o644 << 16 },
    ];
  }
  return zipSync(entries, { level: 9 });
}
