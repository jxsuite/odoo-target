/** Open the same pages of the site as Jx built it and as Odoo shows it, and list what differs. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

const PROPERTIES = [
  "background-color",
  "border-bottom-width",
  "border-radius",
  "border-top-width",
  "box-sizing",
  "color",
  "display",
  "flex-direction",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "line-height",
  "list-style-type",
  "margin-bottom",
  "margin-top",
  "padding-bottom",
  "padding-left",
  "padding-right",
  "padding-top",
  "position",
  "text-align",
  "text-decoration-line",
  "text-transform",
  "vertical-align",
];

interface Seen {
  tag: string;
  styles: string[];
  text: string;
  /** Compared instead of the side margins, which read as 0 or a length for the same `auto`. */
  left: number;
  width: number;
  height: number;
}

export function openBrowser(): Promise<Browser> {
  const executablePath = process.env.CHROME;
  return chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
}

/** Serve a build's folder the way a static host does. */
export function serveBuild(dist: string) {
  return Bun.serve({
    fetch(request) {
      let path = join(dist, decodeURIComponent(new URL(request.url).pathname));
      if (existsSync(path) && statSync(path).isDirectory()) {
        path = join(path, "index.html");
      }
      return existsSync(path)
        ? new Response(readFileSync(path), { headers: { "content-type": Bun.file(path).type } })
        : new Response("", { status: 404 });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
}

/** A page, once it and its live components are there, with everything that went wrong on the way. */
export async function open(
  browser: Browser,
  url: string,
): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { height: 900, width: 1280 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400 && !response.url().endsWith("/favicon.ico")) {
      errors.push(`${response.status()} ${response.url()}`);
    }
  });
  await page.goto(url, { waitUntil: "load" });
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll("owl-component")].every(
          (live) =>
            !live.querySelector("[data-jx-fallback]") &&
            [...live.querySelectorAll("*")].some(
              ({ localName }) => localName.includes("-") && localName !== "owl-root",
            ),
        ),
      null,
      { timeout: 20_000 },
    )
    .catch(() => errors.push("a live component was never mounted"));
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return { errors, page };
}

/** The site's own elements in order, without what the exporter and OWL put around them. */
function look(page: Page): Promise<Seen[]> {
  return page.evaluate((properties) => {
    const seen: Seen[] = [];
    const walk = (parent: Element) => {
      for (const element of parent.children) {
        if (element.matches("script, style, link, template, source")) {
          continue;
        }
        const added = element.matches(
          "owl-component, owl-root, picture, .jx_zone, [data-jx-element], [data-jx-fallback], section.jxo[data-snippet]",
        );
        if (!added) {
          const style = getComputedStyle(element);
          const { height, left, width } = element.getBoundingClientRect();
          seen.push({
            height,
            left,
            styles: properties.map((name) => style.getPropertyValue(name)),
            tag: element.tagName.replace("MAIN", "DIV"),
            text: element.children.length === 0 ? element.textContent.trim() : "",
            width,
          });
        }
        walk(element);
      }
    };
    walk(document.querySelector(".jx_shell") ?? document.body);
    return seen;
  }, PROPERTIES);
}

export async function compare(browser: Browser, built: string, odoo: string): Promise<string[]> {
  const pair = await Promise.all([open(browser, built), open(browser, odoo)]);
  const [ours, theirs] = await Promise.all(pair.map(({ page }) => look(page)));
  await Promise.all(pair.map(({ page }) => page.close()));
  const problems = [
    ...pair[0]!.errors.map((error) => `error in the build: ${error}`),
    ...pair[1]!.errors.map((error) => `error in Odoo: ${error}`),
  ];
  if (ours!.length === 0) {
    problems.push("the built page is empty");
  }
  /* The section that is put around a plain element, so that the builder has a block to select. */
  for (const [at, one] of ours!.entries()) {
    const [other, inside] = theirs!.slice(at, at + 2);
    if (other?.tag === "SECTION" && one.tag !== "SECTION" && inside?.tag === one.tag) {
      theirs!.splice(at, 1);
    }
  }
  const tags = (list: Seen[]) => list.map(({ tag }) => tag).join(" ");
  if (tags(ours!) !== tags(theirs!)) {
    return [...problems, `elements: ${tags(ours!)}\n       in Odoo: ${tags(theirs!)}`];
  }
  for (const [at, one] of ours!.entries()) {
    const other = theirs![at]!;
    const differ = PROPERTIES.flatMap((name, index) =>
      one.styles[index] === other.styles[index]
        ? []
        : [`${name} ${one.styles[index]} -> ${other.styles[index]}`],
    );
    if (Math.abs(one.width - other.width) > 1 || Math.abs(one.height - other.height) > 1) {
      differ.push(`size ${one.width}x${one.height} -> ${other.width}x${other.height}`);
    }
    if (Math.abs(one.left - other.left) > 1) {
      differ.push(`left ${one.left} -> ${other.left}`);
    }
    if (one.text !== other.text) {
      differ.push(`text ${JSON.stringify(one.text)} -> ${JSON.stringify(other.text)}`);
    }
    if (differ.length > 0) {
      problems.push(`${one.tag} (${at}): ${differ.join("; ")}`);
    }
  }
  return problems;
}
