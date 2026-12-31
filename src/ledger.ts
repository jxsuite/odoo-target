/**
 * What earlier releases shipped, kept in `odoo.lock.json` beside `project.json`.
 *
 * A page edited in Odoo keeps the markup it was edited with. When a release stops emitting a class,
 * such a page still names it, so its rules have to go on shipping. The file is written only by
 * `jx-odoo release`: a plain `jx build` reads it, so trying things out leaves no trace in it.
 */
export const LEDGER_FILE = "odoo.lock.json";

export interface Ledger {
  /** The last release made, and the third number of its version. */
  release: number;
  /** Every class a release has shipped, with its rules as last shipped. */
  classes: Record<string, string[]>;
}

export function readLedger(text: string | null): Ledger {
  if (text === null) {
    return { classes: {}, release: 0 };
  }
  const parsed = JSON.parse(text) as Partial<Ledger>;
  if (typeof parsed.release !== "number" || typeof parsed.classes !== "object") {
    throw new TypeError(`${LEDGER_FILE} is not a ledger this version of @jxsuite/odoo can read`);
  }
  return { classes: parsed.classes ?? {}, release: parsed.release };
}

/** The classes shipped before that this export no longer emits. */
export function retired(
  ledger: Ledger,
  current: ReadonlyMap<string, string[]>,
): Map<string, string[]> {
  return new Map(Object.entries(ledger.classes).filter(([name]) => !current.has(name)));
}

/** The ledger after a release: everything it ever held, with today's rules where they changed. */
export function nextLedger(ledger: Ledger, current: ReadonlyMap<string, string[]>): Ledger {
  const classes = { ...ledger.classes, ...Object.fromEntries(current) };
  return {
    classes: Object.fromEntries(
      Object.entries(classes).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    release: ledger.release + 1,
  };
}

export function writeLedger(ledger: Ledger): string {
  return `${JSON.stringify(ledger, null, "\t")}\n`;
}
