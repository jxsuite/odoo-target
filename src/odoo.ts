/** The `odoo` project section, as Jx's build and tools call it. */
import type { EmitFile, EmitHostContext } from "@jxsuite/schema/format-registry";
import { normalizeOdooConfig } from "./config.ts";
import type { OdooConfig } from "./config.ts";
import { exportOdooModules } from "./export.ts";
import type { ProjectConfig } from "./project.ts";
import { zipModule } from "./zip.ts";

export const Odoo = {
  projectData(sectionValue: unknown): OdooConfig {
    return normalizeOdooConfig(sectionValue);
  },

  /**
   * The importable zip of each Odoo series, in the build's output under `odoo/`. It carries the
   * number of the last `jx-odoo release`: a build makes no release of its own.
   */
  emit(
    sectionValue: unknown,
    context: Pick<EmitHostContext, "projectConfig" | "root">,
  ): EmitFile[] {
    /* SAFETY: this package reads a few of the configuration's members and checks each one. */
    const projectConfig = context.projectConfig as unknown as ProjectConfig;
    const odoo = normalizeOdooConfig(sectionValue, projectConfig.name);
    if (!odoo.emit || context.root === undefined) {
      return [];
    }
    const { modules, warnings } = exportOdooModules({ odoo, projectConfig, root: context.root });
    for (const warning of warnings) {
      console.warn(`@jxsuite/odoo: ${warning}`);
    }
    return modules.map(({ files, module, series }) => ({
      content: zipModule(module, files),
      path: `odoo/${series}/${module}.zip`,
    }));
  },
};

export { exportOdooModules, normalizeOdooConfig, zipModule };
