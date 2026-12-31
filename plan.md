# `@jxsuite/odoo` — export a Jx site as an installable Odoo website theme

> **This is the original plan, kept for its reasoning. The [README](README.md) describes what was built.** The main differences:
>
> - Odoo 20 with OWL 3 is the reference. Odoo 18 and 19 both have OWL 2.
> - Pages are converted from the HTML that `jx build` writes instead of being composed again from the source, so there is no second renderer to keep in step.
> - The header and footer are the site's own, in zones the builder can edit.
> - A `module` mode exists beside the theme.
> - No change to the `jx` repository was needed.

## Context

Jx compiles JSON documents to static sites. Odoo's website builder is where a lot of non-developers actually maintain a site. Today there is no path between them: a Jx site can be built, imported from a live URL (`@jxsuite/import`), and deployed — but never handed to someone who wants to keep editing it in Odoo.

The premise behind this work is that the two models are unusually close. Jx renders a JSON tree to HTML with `@vue/reactivity` behind the dynamic parts; Odoo renders QWeb XML to HTML with OWL behind the dynamic parts. Both are "a declarative tree plus a reactive island model". That similarity is real, and this plan exploits it — with two corrections to the original premise, verified in the checkouts:

-   **Odoo 19 ships OWL `3.0.0-alpha.47`, which has no `useState`.** Its reactivity is `signal` / `computed` / `effect` / `proxy` / `markRaw` / `toRaw` / `untrack` plus `useProps()`. `proxy(obj)` is the deep Proxy-based reactive object — the direct analogue of `@vue/reactivity`'s `reactive`, which is what Jx itself uses — and `computed`/`effect` line up by name. Odoo 18 ships OWL 2, where `useState` is correct. The two authoring contracts are nearly disjoint.
-   **Server-side QWeb evaluates Python**, not JavaScript (`ir_qweb.py` `_compile_expr` → `ast.parse(mode='eval')`). Only OWL's _client-side_ QWeb is JavaScript. So the resemblance between Jx templates and QWeb templates holds for the OWL half and breaks for the page half. This single fact shapes the whole design.

The deliverable is a new repo at `/home/batonac/Development/odoo-target`, published as `@jxsuite/odoo`, installable as a Jx extension, that turns a Jx project into an Odoo **theme module** the user can install and then keep editing in the website builder.

## Decisions taken

| Decision | Choice |
| --- | --- |
| Odoo versions | 18 and 19 |
| Custom Jx components | Split by interactivity — static → editable snippets, interactive → OWL islands |
| Module shape / ownership | Theme module (theme_*), records redirected to theme.* templates and copied per website |
| Styling | Hybrid — generated stylesheet plus Jx design tokens mapped into Odoo's SCSS variables |

## The core architecture

Three tiers, chosen by what the source actually is — not by heuristics:

| Jx source | Odoo output | Editable in the builder? |
| --- | --- | --- |
| Plain elements (div, section, h1, img, a…) | QWeb markup inside <div id="wrap" class="oe_structure"> | Yes — text, images, colours, spacing, block order |
| A component where isComponentFullyStatic(def) && !hasAnyIsland(node) | An s_jx_* snippet <section> inlined into the page | Yes — same as above |
| A component with client state, handlers, or a dynamic prototype | <owl-component name="…" props='{…}'/> + a registered OWL component | Movable/deletable as a block; internals protected |

The predicate is not invented — `isComponentFullyStatic` and `hasAnyIsland` already exist in [packages/compiler/src/shared.ts](../Development/jx/packages/compiler/src/shared.ts) and are exactly "renders once, no behaviour". One rescue is needed: `isComponentFullyStatic` returns `false` for _any_ `$ref`, including a repeater bound to `#/state/featured` that we can pre-evaluate perfectly well. Without a rescue clause, the portfolio starter's project grid becomes an island for no reason. The rescue is "has an `on*` key, or a `$prototype` in `{Function, Request, LocalStorage, SessionStorage}`, or an `$expression` where `isMutating` is true".

### Expressions: pre-evaluate for pages, compile for islands

Because server QWeb is Python and Jx expressions are JavaScript operator trees, translating them would mean writing a Python backend for `@jxsuite/runtime/expression` — large, and pointless:

1.  `composePage` + `resolvePrototypes` already know every value at export time. That is the SSG model Jx ships.
2.  A `t-out` is precisely what the builder _cannot_ edit. An author clicking that text and typing gets their edit silently overwritten on the next render. Literal text is what the builder wants.
3.  Anything genuinely dynamic escalates to an OWL island, where the language _is_ JavaScript and `compileExpression(node, opts) → string` from `@jxsuite/runtime/expression` already emits the right source.

So the page arch contains exactly one `t-*` directive: `t-call="website.layout"`. Everything else is literal markup. `evaluateExpression`, `evaluateStaticTemplate` and `resolveRefValue` do the resolving; `JxMappedArray` repeaters and `$switch`/`cases` are expanded at export time.

## Repo layout

```
odoo-target/                       # @jxsuite/odoo
  package.json                     # bin: jx-odoo; no workspace:^ — this ships standalone
  jx-extension.json
  bunfig.toml                      # coverageThreshold, mirroring extensions/feed
  tsconfig.json .oxlintrc.json .oxfmtrc.json LICENSE README.md
  schemas/project.fragment.schema.json      # the "odoo" section
  src/
    Odoo.class.json                # project block { key: "odoo" } + projectData + emit
    odoo.ts                        # $implementation — the emit host
    cli.ts                         # bin
    export.ts                      # exportOdooModule() — pure, no node:fs
    reader.ts compose-io.ts        # ProjectReader + SiteIO adapter (with the format parse hook)
    resolve-static.ts              # ${} / $expression / $switch / mapped-array pre-evaluation
    classify.ts                    # snippet vs island
    xml.ts serialize.ts            # XML writer; JxElement → QWeb
    styles.ts stable-classes.ts    # CSS emission; content-hashed class names
    tokens.ts                      # Jx palette → Odoo SCSS primary variables
    manifest.ts records.ts assets.ts zip.ts
    owl/                           # island emitter, one module per target OWL major
      emit.ts owl2.ts owl3.ts template.ts
    verify.ts                      # install into Odoo + diff (dev path)
  tests/ …
```

Consumed outside the jx monorepo, so `@jxsuite/schema`, `@jxsuite/site` and `@jxsuite/runtime` are real semver deps and **`@jxsuite/compiler` is an optional peer** (it pulls `sharp` + `esbuild`; any project that can run `jx-odoo` already has it, and the `emit` host runs _inside_ it). Lazy-import it and throw a named error when absent.

`extensions/feed` is the structural template throughout — it is the one existing extension that owns a project section and emits derived files.

## The pipeline

The one-sentence description: **run the compiler's own page pipeline up to, but not including, `expandComponents`** — flattening components into an `innerHTML` string is exactly what destroys the structure Odoo wants.

1.  `normalizeOdooConfig(sectionValue, projectConfig)` — hard-fail on a bad module name or version.
2.  `buildProjectExtensionRegistry(root, projectConfig)` from `@jxsuite/compiler/format-host` — required, or every `.md` page composes to `null` and the export is silently empty.
3.  `SiteIO` over the project reader, wiring `parse` to `registry.formats.byExtension(ext, "parse")`. Mirror [packages/server/src/live-preview.ts](../Development/jx/packages/server/src/live-preview.ts).
4.  Routes: `discoverPages` → `loadProjectSections` → `expandDynamicRoutes`, the same call sequence as [site-build.ts:346-388](../Development/jx/packages/compiler/src/site/site-build.ts#L346-L388), so `[slug].json` expands identically to `jx build`. **Under `emit`, `ctx.routes` is already this table** — which is the single strongest reason `emit` is the right hook.
5.  Per route: `composePage(io, route, config, params)` → `resolvePrototypes(...)` → `buildInitialScope(doc.state)` → our `resolveStatic(...)`. **Stop. No `expandComponents`.**
6.  `composePage` has already collected every used component into `doc.$elements`, so the component library needs no discovery code of its own.
7.  Classify each component, serialize each route, threading a shared style bucket and asset bucket.
8.  Emit the module tree, plus a `.zip`.

Output tree:

```
theme_<name>/__manifest__.py
theme_<name>/data/pages.xml           # <template> + theme.website.page + theme.website.menu
theme_<name>/data/assets.xml          # <asset> records → theme.ir.asset
theme_<name>/data/attachments.xml     # ir.attachment (type=url) → theme.ir.attachment
theme_<name>/static/src/scss/primary_variables.scss   # design tokens
theme_<name>/static/src/css/site.css
theme_<name>/static/src/js/<tag>.js   # one per OWL island
theme_<name>/static/src/xml/<tag>.xml # OWL templates, <t t-name="theme_<name>.PvX">
theme_<name>/static/src/img/…
theme_<name>/static/description/icon.png
```

## Theme-module specifics — verified, and not what a data module does

The theme redirect triggers on the **module name starting with `theme_`** ([odoo/tools/convert.py:506](../Development/odoo/odoo/tools/convert.py#L506)), not on category. So the module name is constrained, and `ir.ui.view` / `ir.asset` / `website.page` / `website.menu` / `ir.attachment` records are transparently created as `theme.*` template records, copied per website when the theme is applied.

Four consequences the generator must handle — the XML is **not** identical to the data-module form:

-   **`theme.website.menu.parent_id` is a M2O to `theme.website.menu`, not to a core `website.menu`.** Writing `<field name="parent_id" ref="website.main_menu"/>` is wrong. Omit it and rely on `use_main_menu_as_parent` (default `True`), which attaches to `website.menu_id` at copy time.
-   **`theme.website.page` is narrower than `website.page`.** `_convert_to_base_model` builds only `url`, `view_id`, `website_indexed`, `is_published`, `is_new_page_template` and the five `page_options` fields. **`published_date`, `track` and `website_meta_description` are not carried over**, so per-page meta descriptions are lost at apply time and the user sets them in Odoo's SEO dialog. Per-page `<title>` survives, because `website.layout` honours `<t t-set="additional_title">` set in the `t-call` body.
-   **Assets go through `<asset>` XML records, not the manifest `assets` key.** `_tag_asset` maps `<asset>` to `theme.ir.asset` for a `theme_*` module, which is copied per website; a manifest `assets` entry would create a global `ir.asset` loading on every website, including ones not using the theme. Ship one or the other, never both.
-   **A pure-data theme cannot run `_post_copy`.** `theme.utils._post_copy` dispatches to a Python method named `_<module>_post_copy`, which a data module cannot ship. So the theme cannot toggle Odoo's core header/footer variants. This is fine — the Jx layout's own nav and footer are emitted as the theme's own views inheriting `website.layout` (`theme.ir.ui.view.inherit_id` is a `Reference` accepting either `ir.ui.view` or `theme.ir.ui.view`, and the copy resolves it per website).

`mode: "module"` stays available in the config as the escape hatch for anyone who needs per-page SEO fields or coexistence with an existing theme; only the manifest, the `<data>` wrapper and the three points above differ.

### Delivery, and why it is a data module

`base_import_module` (auto-installed) imports a module **zip** through the UI — `POST /base_import_module/login_upload` with `login`, `password`, `force=1`, `mod_file`, which is `auth='none'`, `csrf=False`, so no session dance. It loads only `.xml` / `.csv` / `.sql` data files plus `static/` and `i18n/`; **Python is never executed**. The commented-out `# assert mod_name.startswith('theme_')` in `_import_zipfile` shows theme modules are the historical purpose of this path — a strong validation of the theme choice.

Two hard constraints follow:

-   **No wildcard globs in any asset path** — `is_wildcard_glob(path)` raises for an imported module. Every file must be listed explicitly, which we always know exactly.
-   `static/**` files become public `ir.attachment` records at `/<module>/static/...`, and `WebAsset._fetch_content` falls back to `ir.attachment` when there is no file on disk — so the asset bundle, and therefore the OWL template XML → `registerTemplate` pipeline, works for a zip-imported module.

Because the generated markup references images via `/web/image/<module>.<xmlid>`, we emit our own `ir.attachment` records with clean xmlids (`type='url'`, `public=True`, `res_model='ir.ui.view'`) — the auto-generated ones are named `attachment_/theme_x/static/src/img/hero_jpg` and are unusable in a URL. That attachment id is also what gives the editor's media dialog replace-and-resize.

## Ownership: what happens on the second export

The theme mechanism gives a clean answer that the data-module path does not. Module records are **templates**; the per-website copies are what the user edits. A re-export ships a new theme version; the copies are only refreshed when the theme is re-applied. Nothing silently rewrites a user's page the way `_load_records_write_on_cow` does for a plain module.

Within a page, the builder's own COW still applies: editing a page copies its `ir.ui.view` with `website_id` set. Two ownership boundaries are therefore available and both should be used:

-   The page body `<div id="wrap" class="oe_structure oe_empty">` — edits COW the page view. Correct for pages, which the user owns after apply.
-   Any drop zone in the theme's **header/footer** views gets `id="oe_structure_jx_<name>"`. The id must literally contain `oe_structure`: `extract_oe_structures` matches `//*[hasclass("oe_structure")][contains(@id,"oe_structure")]`, and `save_oe_structure` then persists the edit as a _separate inheriting view_ (`mode:'extension'`, xpath `position="replace"`) rather than forking the whole layout.

## Styling — stylesheet plus design tokens

Three destinations, one shared bucket:

1.  **Project `style`** → `buildSiteStyleCSS(config.style, config.$media, …)` from `@jxsuite/site/site-style`. Straight reuse: custom properties on `:root`, plain properties on `body`, `@--breakpoint` blocks resolved, colour-scheme queries dual-emitted.
2.  **Component host styles** → `buildComponentCSS(".s_jx_pv_hero", def.style, null, media, null)`. Two things make this work: `styleScopePrefix(tagName, null)` returns its argument verbatim ([packages/compiler/src/shadow.ts](../Development/jx/packages/compiler/src/shadow.ts)), so a class selector is legal where a tag name is expected; and passing `doc: null` suppresses the internal `collectStyles` call, which is the positional-naming path we must avoid.
3.  **Per-element styles** → our own walker in `stable-classes.ts`.

### The stable-class-name problem

`collectStyles` assigns `def.className = "${prefix}-${counter.n}"`, mutating the document in place. Insert one node and every subsequent class name shifts, so a module regenerated after a one-word edit produces a diff touching every rule and every element. We do not patch core; we compute `className = \`${prefix}-${fnv1a32(canonicalJson(style)).toString(36)}\``instead — key-order independent, collision-suffixed, and identical style objects collapse to one rule site-wide (a`display:flex\` used 200 times becomes one rule, which matters because Odoo asset bundles are global).

### Design tokens — the half that makes builder edits stay on-brand

Emit `static/src/scss/primary_variables.scss` into `web._assets_primary_variables` (via an `<asset>` record with `directive: prepend`), `map-merge`\-ing the Jx palette and typography into Odoo's own SCSS maps — `$o-color-palettes` and `$o-theme-font-configs`, both defined in `addons/website/static/src/scss/primary_variables.scss`, which is exactly how real Odoo themes do it. The builder's colour pickers and its `o_cc1..5` colour-combination classes then produce on-brand results, so an edit made in Odoo is consistent with the Jx design rather than fighting it.

**The conflict to expect, stated plainly:** the builder's spacing and colour controls write utility classes (`pt80`, `o_cc1`). Our generated rules and those classes are both present, and at equal specificity the module's stylesheet wins because it appends after Odoo's bundle. Emitting snippet roots with `pt0 pb0` (rather than Odoo's `pt80 pb80` default) is deliberate: the Jx component already carries its own padding, and adding Odoo's would double it. Where a Jx style maps cleanly onto a structural Odoo class the builder understands — `container`, `row`, `col-lg-*` — emit that class instead of a rule. Beyond that, do not attempt semantic Bootstrap inference; it is lossy for exactly the bespoke work that makes a Jx site worth exporting.

## Odoo 18 and 19

The good news is that the split falls almost entirely on one side:

-   **Version-independent** (the whole page/snippet/theme/CSS half): explicit `website.page` records rather than the `page="True"` shorthand removed in 19; `t-out` only, never `t-esc`/`t-raw`; never `o_editable`; no security file at all (a pure-content module needs none, which sidesteps the `ir.model.access.csv` → `ir.access.csv` rename); `s_*` root classes, `data-snippet`, `data-name`, `oe_structure`, `o_cc*` and the `pt/pb` scale all carried over unchanged; the `theme.*` models are stable across versions.
-   **Version-dependent** (islands only): Odoo 18 ships OWL 2 (`useState`, `reactive`, `static props`, `this.props`); Odoo 19 ships OWL 3 (`signal`/`computed`/`effect`/`proxy`, `useProps()`, no `useState`). Odoo 19 also ships an OWL2→OWL3 compatibility layer that restores `this.props`, `this.env`, `render()` and `onWillRender` — but **not** `useState` — and a real addon (`auth_password_policy_signup`) uses the hybrid: `static props` + `this.props` alongside `proxy`.

So `owl/emit.ts` shares the template generator and swaps only the class body: `owl2.ts` emits `useState` + `static props`, `owl3.ts` emits `proxy` + `useProps`. **Emit `this.`\-prefixed template expressions** — mandatory in OWL 3 and forward-compatible with OWL 2, so one template shape serves both. `t-key` on every `t-foreach` is non-negotiable in OWL (hard throw, no index fallback), and `static components` must be emitted per class because OWL resolves child components off `parent.constructor.components` with no global fallback.

The embedding is version-independent in shape: `<owl-component name="theme_x.PvContactForm" props='{"…":…}'/>` plus `registry.category("public_components").add("theme_x.PvContactForm", C)`. Verified in `addons/website/static/tests/core/public_component_edit.test.js`: it mounts into `<owl-root contenteditable="false" data-oe-protected="true">` and gets `pointer-events: none` in edit mode — the builder moves or deletes the block and never corrupts its internals, and the saved arch keeps only `name`/`props`. That is a near-exact analogue of Jx's own `data-jx-props` mechanism.

> **Verify before building the island emitter (cannot be checked from this checkout — it is master-only):** that Odoo 18 has the `public_components` registry and the `<owl-component>` interaction, and which OWL major it actually bundles. If 18 lacks the registry, islands on 18 fall back to `Interaction.mountComponent` or are degraded to static, and only that module changes.

## Page emission shape

```xml
<odoo>
  <template id="page_work" name="Work">
    <t t-call="website.layout">
      <t t-set="additional_title">Work</t>
      <div id="wrap" class="oe_structure oe_empty">
        <section class="s_jx_pv_hero pt0 pb0" data-snippet="s_jx_pv_hero" data-name="Hero">…</section>
        <owl-component name="theme_aperture.PvContactForm" props='{"heading":"Project inquiry"}'/>
      </div>
    </t>
  </template>

  <record id="page_work_page" model="website.page">
    <field name="url">/work</field>
    <field name="view_id" ref="page_work"/>
    <field name="is_published">True</field>
  </record>
  <record id="page_work_menu" model="website.menu">
    <field name="name">Work</field>
    <field name="page_id" ref="page_work_page"/>
    <field name="sequence" type="int">20</field>
  </record>
</odoo>
```

Every top-level `<section>` carries `data-snippet` **and** `data-name` by hand — Odoo's own snippet templates omit them because the server injects them at insertion time, and a generator writing page markup directly gets neither, which means no block overlay in the builder. The snippet root class repeats the template id, because builder option `selector`s key off it. `<template>` attributes stay inside the `_tag_template` allowlist (`id`, `t-name`, `name`, `inherit_id`, `website_id`, `key`, `track`, `priority`, `active`, `customize_show`, `groups`, `primary`, `forcecreate`, `context`).

Odoo data files are parsed by lxml, so `xml.ts` is strict XML, not HTML: void elements self-close (reuse `SELF_CLOSING` from `shared.ts`), non-void elements always get a close tag, `&nbsp;` becomes `&#160;` (XML defines only five named entities), boolean attributes get a value, and **no inline `<script>` or `<style>` in the arch, ever** — which removes the CDATA problem rather than solving it. Any subtree the serializer cannot handle falls back to `renderStaticNode` → HTML → re-parsed through the same writer, with a warning recorded, so the output is always complete and every warning is a concrete backlog item.

## The `odoo` project.json section

Owned by `Odoo.class.json`'s `project` block (`key: "odoo"`), schema in `schemas/project.fragment.schema.json` with `$id` `https://jxsuite.com/schema/ext/odoo/project/v1`. `required: ["module"]`, so the section is never accidentally empty — `emit` is gated on a non-empty section value.

Keys: `module` (required, `^[a-z][a-z0-9_]*$`; prefixed with `theme_` in theme mode), `mode` (`"theme"` default | `"module"`), `name`, `version` (`"1.0"`; **2 or 3 parts only** — the loader prefixes the series, and a 4/5-part version not matching the series silently sets `installable=False`, which then trips `assert terp.get('installable', True)` on import), `author`, `license`, `category`, `summary`, `website`, `depends`, `icon`, `outDir`, `zip`, `classPrefix` (`"jxo"`), `layout`, `stripLayout`, `wrap`, `islands` (`"owl"` | `"static"` | `"error"`), `islandComponents` / `snippetComponents` (force lists), `owlVersion` (`"auto"` | `2` | `3`), `snippets.{palette,group,prefix}`, `menu.{enabled,start,step,exclude}`, `pages.{include,exclude,published,trailingSlash}`, `assets.{bundle,siteStyle}`, `tokens.{enabled,colors,fonts}`, `images.{attachments,dir}`.

One test that matters more than it looks: **ajv `useDefaults` injection must equal `normalizeOdooConfig` output** for every key declaring a default. Two lists of defaults in two languages with nothing comparing them is how a sibling extension shipped a config key that did nothing.

## Changes to the `jx` repo

Two lines in [packages/compiler/package.json](../Development/jx/packages/compiler/package.json)'s `exports` map. No behaviour change, no new core code:

```jsonc
"./shared": "./src/shared.ts",
"./prototype-resolver": "./src/site/prototype-resolver.ts"
```

`./shared` buys `isComponentFullyStatic`, `hasAnyIsland`, `isDynamic`, `buildInitialScope`, `evaluateStaticTemplate`, `resolveRefValue`, `buildComponentCSS`, `renderStaticNode`, `escapeHtml`, `SELF_CLOSING`. `./prototype-resolver` buys `resolvePrototypes` — without it a page's `state.featured: {$prototype: "ContentCollection"}` never loads and every content-driven grid exports empty.

Deliberately **not** requested: `collectStyles` (we replace it), and the private `resolveDocTemplates` / `expandMappedArrayStatic` / `expandMapTemplate` (we mirror them in `resolve-static.ts` with loud rather than silent failure — `renderStaticNode` returns `""` for a mapped array, which would delete the portfolio starter's entire project grid without a word).

Per the repo's own policy these two lines are a public-surface change, so the same PR carries a `specs/extensions.md` note and a `bun run spec:bump ... patch`, plus `bun run docs:generate`.

## Verification

**Units** (`bun test --isolate`, per-file coverage threshold in `bunfig.toml`): the mandatory `extension-manifest.test.ts` (manifest validates against `@jxsuite/schema/extension-manifest.schema.json` with Ajv2020; `pkg.jx` correct; every `.class.json` addressable via `exports`; fragment standalone-valid; schema defaults == code defaults); XML escaping; serializer fixtures covering `${}`, `$expression`, `$switch`, mapped arrays (including empty and unresolvable), `$ref`, `innerHTML`, `<slot>`; stable-class determinism and collision handling; the classify matrix (pure static, `$ref`\-only → snippet, `on*` → island, static def with dynamic instance props → island).

**Odoo correctness without an Odoo**: every emitted `.xml` passes `XMLValidator.validate()` (`fast-xml-parser`, no native deps); `<template>` attributes stay inside the allowlist; the emitted `__manifest__.py` parses as a Python dict literal; and a **denylist test** asserting the emitter can never produce `t-esc`, `t-raw`, `page="True"`, `o_editable`, a glob in an asset path, a `parent_id` ref on a theme menu, or both an `<asset>` record and a manifest `assets` entry for the same file. That test is the research in this plan, encoded — it costs 30 lines and prevents the entire class of "followed an Odoo 16 tutorial" regression.

**End to end** (`ODOO_E2E=1`, or `jx-odoo --verify`): run Odoo from `/home/batonac/Development/odoo` against a local Postgres for the developer loop; a pinned `Dockerfile.e2e` for CI, `workflow_dispatch` only, added at M3 — Odoo 19.5 is alpha and a published image may not exist, so v1's pass bar must not depend on one. Upload the zip, apply the theme, then:

-   _Structural gate (hard, and the real v1 bar):_ module state `installed`; no `ERROR`/`CRITICAL` in the Odoo log during import; every exported route returns 200; each route's DOM contains its `<h1>` text; **zero failed or 4xx/5xx requests** for CSS/JS/images; zero uncaught console exceptions. Binary, cheap, and it catches every class of generator bug.
-   _Fidelity gate:_ `buildSite` the same project into a temp dir, serve it with `Bun.serve`, screenshot both at 1440×900 logged out, `pixelmatch` at `threshold: 0.15`. Gate on **`wrapFidelity` ≥ 92** measured over the `#wrap` box only — excluding Odoo's own header and footer is not cheating, because we _want_ that chrome. Report full-page fidelity for information. Keep `--min-fidelity` (the pass bar) and `--diff-threshold` (per-pixel colour tolerance) distinct in the CLI wording; conflating them is how a `jx-import` run scoring 8% once exited 0.
-   _Computed-style diff:_ for elements matched by stable class, compare `getComputedStyle` across a fixed property list (font, colour, spacing, display) Jx vs Odoo, and report the top mismatches. A pixel score says "wrong"; this says "Bootstrap's `body { font-family }` beat your `:root` sheet". Not gated in v1 — it is the debugging instrument.
-   _Editability check_ (the one that proves the actual goal): drive the builder headlessly — open `/work` in edit mode, assert each top-level section shows a block overlay (`data-snippet` present), edit a heading, save, and assert the page's `ir.ui.view` forked to a `website_id`\-scoped copy with the new text, that the `theme.ir.ui.view` template is unchanged, and that a subsequent re-export plus theme re-apply is the only thing that touches the copy.

## Milestones

-   **M0 — bootstrap.** Repo, configs, `jx-extension.json`, `Odoo.class.json`, the project fragment, `config.ts`. Green: manifest test + config defaults test.
-   **M1 — the serializer, standalone.** `xml.ts`, `serialize.ts`, `stable-classes.ts`, `manifest.ts`, `records.ts`, `zip.ts` against a hand-written one-page fixture. Green: the denylist test.
-   **M2 — full static export of a real starter.** The two `exports` lines land. `compose-io.ts`, `resolve-static.ts`, `classify.ts`, `styles.ts`, `assets.ts`, `export.ts`, `odoo.ts`, `cli.ts`. Target `packages/starters/sites/portfolio` — `.md` pages, a `[slug].json` dynamic route, a `ContentCollection`, 12 components. Islands degraded to `"static"` so the site is complete. _Demo:_ `theme_aperture.zip` uploaded, theme applied, `/`, `/work`, `/about`, `/contact` and six project pages render. This is where the project either works or does not.
-   **M3 — verification and design tokens.** `verify.ts`, the structural gate, `wrapFidelity`, the computed-style diff, the editability check. `tokens.ts` and the primary-variables asset. Ratchet CSS until `wrapFidelity` ≥ 92. **This is v1.0.**
-   **M4 — OWL islands.** `owl/`, `compileExpression` → OWL 2 and OWL 3 bodies, `<owl-component>` embedding, per-island `<asset>` records, the Odoo 18 verification above. Flip `islands` to `"owl"`.
-   **M5 — polish.** Palette snippets (`website.snippets` xpath into `snippet_structure`, generated thumbnails), `mode: "module"`, nested menus, `i18n/*.po`, theme description assets.

## Non-goals for v1

Round-trip (Odoo → Jx) — one direction only, though `@jxsuite/markup`'s `htmlToJx` is the obvious starting point later, and keeping stable class names is what would make it tractable. No Python generation and no server-side QWeb expressions (`t-field`, `t-options`, `t-groups`, `t-call-assets`, `t-lang`). No Odoo model binding, no `website_form`, no data-driven pages backed by Odoo records. No image optimization (`sharp` is heavy and Odoo's own pipeline would fight it) — originals only, no `srcset`, no `<picture>`. No custom builder options (`Builder*` components / `website-plugins` plugins); generated snippets get Odoo's generic options. No multi-website targeting beyond what the theme mechanism gives for free. Shadow-DOM components escalate to islands or warn. No incremental export — the module is a build artifact, regenerated whole.
