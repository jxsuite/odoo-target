# `@jxsuite/odoo`

> Export a Jx site as an Odoo module: install it to get the site, update it to get the changes.

The module holds the whole site: its pages with their content, header and footer, images, styles and live components. Once it is installed, the pages are ordinary Odoo website pages, which people edit in the website builder. Later releases of the module bring new styles, components and pages to every Odoo it is installed in, and leave alone what was edited there.

It supports Odoo 20 (OWL 3), 19 and 18 (OWL 2). Every change is tested in all three.

## Use it

The site needs one setting in its project file, the module's name:

```json
{
  "odoo": { "module": "acme" }
}
```

Then, in the project's folder:

```sh
jx-odoo export     # build the site and write the module
jx-odoo release    # the same with the next version number, for handing out
```

Both write `odoo/<series>/theme_acme/` and the same thing as `theme_acme.zip`.

| Option            | Effect                                                  |
| ----------------- | ------------------------------------------------------- |
| `--series <list>` | Odoo series to write for, such as `20.0,18.0`           |
| `--mode <mode>`   | `theme` or `module`                                     |
| `--out <folder>`  | where to write, from the project's folder               |
| `--no-build`      | export the site as last built, without `jx build` first |

`jx-odoo release` keeps a record in `odoo.lock.json`. **Commit that file**: it holds the release number and the styles that pages edited in Odoo may still use.

The package is not on npm yet, so install it from this repository: `bun add -d --trust github:jxsuite/odoo-target`. Bun runs the package's own build step only with `--trust`, and `jx-odoo` needs it.

### As a Jx extension

List `@jxsuite/odoo` in the project's `extensions` and every `jx build` also writes `odoo/<series>/<module>.zip` into the build's output. That folder is what gets published, so the zip can then be downloaded from the site. Set `odoo.emit` to `false` to prevent that.

## Install and update

|         | From a zip (no access to the server needed)       | From the addons path                                              |
| ------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| Install | Apps → Import Module (needs `base_import_module`) | put the folder there, restart Odoo, update the apps list, install |
| Update  | import the new zip the same way                   | replace the folder, then `odoo -u theme_acme`                     |

Importing a zip also applies the theme when the database has one website and that has no theme yet. Otherwise, choose the theme for each website it is meant for, as with any Odoo theme.

What an update does:

| In Odoo                                              | After the update                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| A page, header or footer nobody edited               | has the new content                                                                  |
| One that was edited in the builder                   | keeps its content, and gets the new styles and component behaviour                   |
| A page the site no longer has                        | is removed                                                                           |
| A page made in Odoo                                  | is untouched                                                                         |
| A component's styles                                 | change everywhere, edited pages included, as long as its elements are still the same |
| A component whose elements changed                   | has the new form on unedited pages; edited ones keep the old form and its styles     |
| A page's address or published state, changed in Odoo | is set back to the site's                                                            |

Changes made in Odoo do not come back to the Jx site.

## What becomes what

| In the Jx site                               | In Odoo                                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| A page                                       | a website page of plain markup, editable in the builder                                |
| A layout                                     | a template, with its header and footer as separate editable zones                      |
| A component without behaviour                | plain markup, and a block in the builder's palette                                     |
| A component with behaviour                   | an OWL component: a block to move or delete, whose inside is not edited in the builder |
| Such a component where OWL has no equivalent | the custom element Jx built, wrapped for Odoo. The export says which and why           |
| Images                                       | attachments, so the builder can replace them                                           |
| Styles                                       | one stylesheet that applies to the site's own markup                                   |
| Color tokens                                 | Odoo's palette, when all five colors are found or named                                |

## Settings

All go in the `odoo` section. Only `module` is required.

| Setting                                           | Default    | Meaning                                                                                                                                               |
| ------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `module`                                          |            | technical name. In theme mode `theme_` is added. Changing it later makes a different module                                                           |
| `mode`                                            | `"theme"`  | `theme`: chosen per website, each with its own copy. `module`: shown by every website of the database                                                 |
| `series`                                          | `["20.0"]` | any of `20.0`, `19.0`, `18.0`                                                                                                                         |
| `version`                                         | `"1.0"`    | the middle of the version: `20.0.1.0.7` is release 7 of 1.0 for Odoo 20                                                                               |
| `name`, `summary`, `author`, `website`, `license` |            | what the Apps list shows; `license` is `LGPL-3` unless set                                                                                            |
| `depends`                                         | `[]`       | Odoo modules needed besides `website`                                                                                                                 |
| `pages`                                           | all        | `include` and `exclude` lists of routes; `*` is one segment, `**` any number                                                                          |
| `islands`                                         | `"owl"`    | `element` ships every live component as the custom element Jx built                                                                                   |
| `chrome`                                          | `true`     | show the site's header and footer on Odoo's own pages (shop, portal, sign-in). This replaces Odoo's header there, **with its cart and sign-in links** |
| `menu`                                            | `false`    | add the header's links to the Odoo menu as well                                                                                                       |
| `snippets`                                        | `true`     | offer the site's components in the builder's palette                                                                                                  |
| `tokens`                                          | on         | `enabled`, and `colors`: a token or hex color for `o-color-1` … `o-color-5` where the guess is wrong                                                  |
| `outDir`                                          | `"./odoo"` | where `jx-odoo` writes                                                                                                                                |
| `emit`                                            | `true`     | as an extension, write the zip into the build's output                                                                                                |

## Limits

- **State at the page's level is not exported**, only that of components. The export warns about pages that use it.
- Only components that stand as a block of their own on some page are offered in the palette.
- After a page is edited in Odoo 20, search engines and readers without JavaScript no longer see the content of its live components. Odoo saves them empty.
- An address that starts with an installed language's code, such as `/en/about`, is read by Odoo as that language. The export warns about it.
- Odoo writes its own `og:` and `twitter:` tags, from the page's title and description, in place of the site's.
- The current page is not marked with `aria-current` in the header, which all pages share.
- `<picture>` becomes `<img>`, which the builder can edit. The extra formats and sizes are dropped, and the image can stand a few pixels differently.
- The browser's own 8px margin around `body` is not reproduced. A site that wants one has to set it.
- A font size on `html` also changes the size of Odoo's own elements.
- Odoo accepts uploads up to 128 MB (`web.max_file_upload_size`) and files up to 100 MB. For more, use the addons path.
- The site must have been built by a current Jx compiler.

## How it works

`jx build` runs first and this package converts the HTML it wrote, so what Odoo shows is what the site shows. Only live components are read from their source, to compile their templates and expressions for OWL. Nothing in Jx itself changes.

Some of the output looks odd until you know which behaviour of Odoo it answers:

- **Text in views is escaped twice.** Odoo's server-side QWeb writes a view's text out without escaping it again.
- **`data-jx-part`** keeps touching inline elements apart. The builder's editor joins those that look the same, and Odoo 18's unwraps a `<span>` without attributes.
- **The home page's content is a view of its own**, since `$0` inside an XPath replacement means "the original node" and a price can be `$0`.
- **Asset paths start with a slash**, which is how the files of an imported zip are found.
- **`data/sync.xml`** does for an imported zip what Odoo does itself for a module on disk: it applies the theme, removes what a release dropped, and unmarks views only the import touched, which would otherwise count as edited and get no further updates.
- **Class names come from a component's elements, not its styles**, so restyling keeps the names that edited pages use.
- **`:not(.jx_.jx_)`** adds weight to a `position` rule, to win over the one Odoo sets on children of sections.

## Develop

```sh
bun install
bun run test        # builds tests/fixture with the real compiler, mounts components in OWL 2 and 3
bun run lint && bun run typecheck && bun run format:check
```

To see an export in a real Odoo, with Docker running and Chrome installed:

```sh
bun run e2e 20.0    # or 19.0, 18.0; under a minute each once the images are there
```

It installs two releases of the fixture site, edits pages between them as the website builder would, and compares every page's elements and computed styles with the Jx build. `CHROME` names the browser's program where it is not in the usual place.

`main` takes changes through pull requests whose `ci` check passed. That covers the above, and the packed package installed into a site of its own. A pull request's title is a [conventional commit](https://www.conventionalcommits.org), since it becomes the commit. Dependabot's pull requests merge themselves once `ci` passes.

## Releasing

Merge the pull request named "chore(main): release …", which is kept up to date with the next version and its changelog. That tags the version and publishes it to npm. `feat:` and `fix:` changes make a release; the others wait for the next one.

npm takes the package from the release workflow without a token, once it has been told to. The package has to exist for that, so its owner does this once, with a first version:

```sh
npm publish --access public
npm trust github @jxsuite/odoo --file release-please.yml --repo jxsuite/odoo-target --allow-publish
```
