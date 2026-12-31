#!/usr/bin/env bash
# Pack the package as npm would, install it into the fixture site from outside this repository, and
# run it there with Node. It catches what the tests cannot: a file missing from the package, or a
# dependency that is only declared for development.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
site="$(mktemp -d)"
trap 'rm -rf "$site"' EXIT

cd "$repo"
npm pack --silent --pack-destination "$site" >/dev/null
cp -r tests/fixture/. "$site"
cd "$site"
echo '{ "name": "site", "private": true }' >package.json
compiler="$(cd "$repo" && node -p 'require("./package.json").devDependencies["@jxsuite/compiler"]')"
npm install --silent --no-audit --no-fund "@jxsuite/compiler@$compiler" ./jxsuite-odoo-*.tgz

npx --no-install jx-odoo release
for series in 20.0 19.0 18.0; do
  test -s "odoo/$series/theme_fixture.zip"
done
test -s odoo.lock.json

# The other way in: as an extension of the build.
node -e '
  const fs = require("node:fs");
  const project = JSON.parse(fs.readFileSync("project.json", "utf8"));
  fs.writeFileSync("project.json", JSON.stringify({ ...project, extensions: ["@jxsuite/odoo"] }));
'
npx --no-install jx build
test -s dist/odoo/20.0/theme_fixture.zip
echo "the package works"
