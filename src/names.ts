/** Names that stay the same from one export to the next, for as long as what they name does. */

/** FNV-1a over UTF-16 units: short, stable, and nothing here needs it to resist an attacker. */
export function hash(text: string): string {
  let value = 0x81_1c_9d_c5;
  for (let at = 0; at < text.length; at += 1) {
    value ^= text.charCodeAt(at); // oxlint-disable-line unicorn/prefer-code-point -- over UTF-16 units
    value = Math.imul(value, 0x01_00_01_93) >>> 0;
  }
  return value.toString(36).padStart(7, "0");
}

export function pascal(tag: string): string {
  return tag
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")
    .replace(/^(?=\d)/u, "_");
}

export function snake(text: string): string {
  return (
    text
      .normalize("NFKD")
      .replaceAll(/[\u0300-\u036F]/gu, "")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "_")
      .replaceAll(/^_+|_+$/gu, "") || "x"
  );
}

/** `pv-project-card` as an author would say it, without the project's prefix. */
export function label(tag: string): string {
  const words = tag.split(/[-_]+/u).filter(Boolean);
  const [first, ...rest] = words;
  const kept = rest.length > 0 && first!.length <= 3 ? rest : words;
  const text = kept.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Hands out names, telling two keys apart that would otherwise read the same. */
export class Names {
  readonly #byKey = new Map<string, string>();
  readonly #taken = new Set<string>();

  of(key: string, wanted: string): string {
    const known = this.#byKey.get(key);
    if (known !== undefined) {
      return known;
    }
    const name = this.#taken.has(wanted) ? `${wanted}_${hash(key).slice(0, 5)}` : wanted;
    this.#taken.add(name);
    this.#byKey.set(key, name);
    return name;
  }
}
