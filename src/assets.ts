/** The files a page or a stylesheet points at, moved into the module and addressed from there. */
import { posix } from "node:path";
import { Names, snake } from "./names.ts";
import type { Project } from "./project.ts";

export interface Attachment {
  id: string;
  name: string;
  url: string;
}

const IMAGE = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/iu;
const FONT = /\.(?:eot|otf|ttf|woff2?)$/iu;
const OTHER_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu;

function split(url: string): { path: string; suffix: string } {
  const at = url.search(/[?#]/u);
  return at === -1 ? { path: url, suffix: "" } : { path: url.slice(0, at), suffix: url.slice(at) };
}

export class AssetStore {
  readonly #project: Project;
  readonly #module: string;
  readonly #routes: ReadonlySet<string>;
  readonly #origin: string;
  readonly #paths = new Names();
  readonly #ids = new Names();
  readonly #known = new Map<string, string | null>();
  readonly files = new Map<string, Uint8Array>();
  readonly attachments = new Map<string, Attachment>();
  readonly missing = new Set<string>();

  constructor(project: Project, module: string, routes: ReadonlySet<string>) {
    this.#project = project;
    this.#module = module;
    this.#routes = routes;
    this.#origin = (project.config.url ?? "").replace(/\/+$/u, "");
  }

  /** The site path a URL names, seen from the page at `base`; null for one that leaves the site. */
  #path(url: string, base: string): { path: string; suffix: string } | null {
    let local = url.trim();
    if (this.#origin !== "" && local.startsWith(`${this.#origin}/`)) {
      local = local.slice(this.#origin.length);
    }
    if (local === "" || OTHER_SCHEME.test(local)) {
      return null;
    }
    const { path, suffix } = split(local);
    return path === ""
      ? null
      : { path: posix.resolve(base === "/" ? "/" : `${base}/`, path), suffix };
  }

  /**
   * A stable name for a file. The build writes a resized image as `hero-1600-596a9f7f.jpeg`, a name
   * that changes with the picture; `hero.jpeg` lets a page edited in Odoo show the new one.
   */
  #store(path: string): string | null {
    const known = this.#known.get(path);
    if (known !== undefined) {
      return known;
    }
    const bytes = this.#project.served(path);
    if (bytes === null) {
      this.#known.set(path, null);
      return null;
    }
    const extension = posix.extname(path).toLowerCase();
    const folder = IMAGE.test(path) ? "img" : FONT.test(path) ? "fonts" : "files";
    const stem = decodeURIComponent(path)
      .slice(1, extension === "" ? undefined : -extension.length)
      .replace("_optimized/", "")
      .replace(/^(?:images|img|assets)\//u, "")
      .replace(/-\d+-[0-9a-f]{8}$/u, "");
    const name = this.#paths.of(path, `${snake(stem)}${extension}`);
    const target = `static/src/${folder}/${name}`;
    this.files.set(target, bytes);
    const url = `/${this.#module}/${target}`;
    this.#known.set(path, url);
    return url;
  }

  /** Where a file is once it is in the module; the URL as given when it names no file of ours. */
  file(url: string, base = "/"): string {
    const local = this.#path(url, base);
    if (local === null) {
      return url;
    }
    const stored = this.#store(local.path);
    if (stored === null) {
      this.missing.add(local.path);
      return url;
    }
    return /\.svg$/iu.test(local.path) || FONT.test(local.path) ? stored + local.suffix : stored;
  }

  /**
   * An image as an attachment, which is what lets the website builder's media dialog replace, crop
   * and resize it. The builder has nothing to offer an SVG there, so one is served as it is.
   */
  image(url: string, base = "/"): string {
    const stored = this.file(url, base);
    if (!stored.startsWith(`/${this.#module}/`) || !IMAGE.test(split(stored).path)) {
      return stored;
    }
    const name = posix.basename(split(stored).path);
    const id = this.#ids.of(stored, `img_${snake(name)}`);
    this.attachments.set(id, { id, name, url: stored });
    return `/web/image/${this.#module}.${id}`;
  }

  /** A link: a page by the URL Odoo serves it at, a file by its place in the module. */
  link(url: string, base = "/"): string {
    const local = this.#path(url, base);
    if (local === null) {
      return url;
    }
    const route = local.path.replace(/(?:\/index)?\.html$/u, "").replace(/\/+$/u, "") || "/";
    if (this.#routes.has(route)) {
      return route + local.suffix;
    }
    return this.#store(local.path) ?? url;
  }

  /** Any string that is wholly a site path, for values whose use is not known. */
  value(text: string): string {
    if (/^\/[^\s/][^\s]*$/u.test(text)) {
      const route = split(text).path.replace(/\/+$/u, "");
      return this.#routes.has(route) ? this.link(text) : (this.#store(split(text).path) ?? text);
    }
    return text;
  }
}
