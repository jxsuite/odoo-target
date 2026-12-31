/** Enough of an XML parser to refuse what lxml would: unbalanced tags, bare ampersands, prefixes. */
export function XMLParser(text: string): void {
  const open: string[] = [];
  const rest = text
    .replace(/^<\?xml[^>]*\?>/u, "")
    .replaceAll(
      /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[A-Za-z_][\w.-]*="[^"<]*")*)\s*(\/?)>/gu,
      (_whole, closing: string, name: string, attrs: string, empty: string) => {
        if (/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/u.test(attrs)) {
          throw new Error(`bad entity in <${name}${attrs}>`);
        }
        const names = [...attrs.matchAll(/\s([\w.-]+)=/gu)].map(([, attr]) => attr);
        if (new Set(names).size !== names.length) {
          throw new Error(`an attribute twice in <${name}${attrs}>`);
        }
        if (closing) {
          const last = open.pop();
          if (last !== name) {
            throw new Error(`</${name}> closes <${last}>`);
          }
        } else if (!empty) {
          open.push(name);
        }
        return "";
      },
    );
  if (open.length > 0) {
    throw new Error(`never closed: ${open.join(", ")}`);
  }
  const bad = /<|&(?!(?:amp|lt|gt|quot|apos|#\d+);)/u.exec(rest);
  if (bad) {
    throw new Error(`not XML: ${rest.slice(bad.index, bad.index + 60)}`);
  }
}
