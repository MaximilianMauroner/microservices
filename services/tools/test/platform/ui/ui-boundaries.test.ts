import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importSpecifiers, parseTree } from "../../support/source-ast.js";

const toolsRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** Legacy files with relative imports into platform/ui/components/ui; new files must use "@/components/ui/...". */
const LEGACY_RELATIVE_UI_PRIMITIVE_FILES = new Set([
  "app/routes/__root.tsx",
  "app/routes/app-review.tsx",
  "app/routes/connect.tsx",
  "app/routes/consent.tsx",
  "app/routes/settings.tsx",
  "app/routes/sign-in.tsx",
  "products/bodyshop/ui/foods.tsx",
  "products/bodyshop/ui/kit.tsx",
  "products/bodyshop/ui/progress.tsx",
  "products/bodyshop/ui/settings.tsx",
  "products/bodyshop/ui/today.tsx",
  "products/dashboard/ui/documents-page.tsx",
  "products/dashboard/ui/tools-directory.tsx",
  "products/feedback/clipboard.ts",
  "products/feedback/public-page.tsx",
  "products/feedback/question-editor.tsx",
  "products/feedback/ui.tsx",
  "products/kitchen/ui/action-toast.ts",
  "products/kitchen/ui/ingredients.tsx",
  "products/kitchen/ui/kitchens.tsx",
  "products/kitchen/ui/kit.tsx",
  "products/kitchen/ui/lines.tsx",
  "products/kitchen/ui/pantry.tsx",
  "products/kitchen/ui/recipes.tsx",
  "products/kitchen/ui/shopping.tsx",
  "products/kitchen/ui/week.tsx",
  "products/publisher/ui/family-qr-page.tsx",
  "products/publisher/ui/manage-page.tsx",
  "products/publisher/ui/publish-page.tsx",
  "products/publisher/ui/upload-link-manager.tsx",
  "products/status/ui/tools-status.tsx"
]);

describe("Tools UI component boundaries", () => {
  it("keeps components.json aliases aligned with tsconfig.json and platform/ui", async () => {
    const componentsJson = JSON.parse(await readFile(path.join(toolsRoot, "components.json"), "utf8"));
    const tsconfigJson = JSON.parse(await readFile(path.join(toolsRoot, "tsconfig.json"), "utf8"));

    expect(tsconfigJson.compilerOptions.paths["@/*"]).toEqual(["./platform/ui/*"]);
    expect(componentsJson.aliases).toEqual({
      components: "@/components",
      utils: "@/lib/utils",
      ui: "@/components/ui",
      hooks: "@/components/ui"
    });
    for (const dir of ["platform/ui/components", "platform/ui/components/ui", "platform/ui/lib"]) {
      await expect(access(path.join(toolsRoot, dir))).resolves.toBeUndefined();
    }
  });

  it("keeps @base-ui/react and @shadcn/react inside platform/ui and enforces alias conventions", async () => {
    const violations: string[] = [];
    for (const { rel, ast } of await parseTree(toolsRoot, ["app", "products"], /\.(ts|tsx)$/)) {
      for (const spec of importSpecifiers(ast)) {
        if (spec === "@base-ui/react" || spec.startsWith("@base-ui/react/") || spec === "@shadcn/react" || spec.startsWith("@shadcn/react/")) {
          violations.push(`${rel}: do not fork or bypass shadcn primitives (${spec}); wrap a primitive from @/components/ui`);
        }
        if ((spec.startsWith("@/components/") || spec.startsWith("@/lib/")) && /\.(js|ts|tsx)$/.test(spec)) {
          violations.push(`${rel}: omit file extension on alias import ${JSON.stringify(spec)}`);
        }
        if (spec.startsWith(".") && spec.includes("platform/ui/components/ui/") && !LEGACY_RELATIVE_UI_PRIMITIVE_FILES.has(rel)) {
          violations.push(`${rel}: use "@/components/ui/..." alias instead of relative import ${JSON.stringify(spec)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
