"""Runs in `odoo shell`: import a release, or make the edits a user makes in the website builder.

What is there afterwards is printed as one JSON line, which run.ts reads.
"""
import json
import os

from lxml import etree

NAME = os.environ["MODULE"]
site = env["website"].search([], limit=1)


def view(key):
    views = env["ir.ui.view"].with_context(active_test=False, website_id=site.id)
    named = [("key", "=", f"{NAME}.{key}")]
    return views.search([*named, ("website_id", "=", site.id)], limit=1) or views.search(
        [*named, ("website_id", "=", False)], limit=1
    )


def edit(key, tag, text):
    """Save one element the way the builder does, which copies a shared view for the website."""
    target = view(key)
    arch = etree.fromstring(target.arch)
    element = next(found for found in arch.iter(tag) if found.text)
    element.text = text
    target.save(
        etree.tostring(element, encoding="unicode", with_tail=False),
        xpath=arch.getroottree().getpath(element),
    )


if os.environ.get("ZIP"):
    with open(os.environ["ZIP"], "rb") as file:
        env["ir.module.module"]._import_zipfile(file)
if os.environ.get("EDIT"):
    edit("page_about", "h2", "Edited in Odoo")
    edit("oe_structure_jx_base_header", "a", "Edited link")
env.cr.commit()
# The running servers hear of the change from this. Odoo 20 sends it with the commit.
if hasattr(env.registry, "signal_changes"):
    env.registry.signal_changes()
env.invalidate_all()

module = env["ir.module.module"].search([("name", "=", NAME)])
own = env["ir.ui.view"].with_context(active_test=False).search([("key", "=like", f"{NAME}.%")])
found = {
    "state": module.state,
    "version": module.latest_version,
    "theme": site.theme_id.name or None,
    "pages": sorted(
        set(env["website.page"].search([("website_id", "in", [site.id, False])]).mapped("url"))
    ),
    "edited": sorted(
        {v.key.split(".")[1] for v in own if v.website_id == site and v.arch_updated}
    ),
}
print("RESULT " + json.dumps(found))
