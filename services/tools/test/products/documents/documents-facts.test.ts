import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { documentsFacts } from "../../../products/dashboard/ui/documents-page.js";

describe("Documents", () => {
  it("counts recent edits as a rolling 24 hours and says when only part of the list is loaded", () => {
    expect(documentsFacts({ loaded: 1, more: false, editedRecently: 0 })).toBe("1 document active · 0 edited in the last 24 hours · no expiry due");
    expect(documentsFacts({ loaded: 50, more: true, editedRecently: 3, nextExpiryIn: "2d" })).toBe("50+ documents loaded · 3 edited in the last 24 hours among loaded · earliest loaded expiry in 2d");
  });

  it("keeps a visible focus ring on every document menu control", async () => {
    const styles = await readFile(new URL("../../../products/documents/styles.css", import.meta.url), "utf8");
    const rules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
      selectors: selector!.replace(/\/\*[\s\S]*?\*\//g, "").split(",").map((part) => part.trim()),
      body: body!,
    }));
    const menuFocusRules = rules.filter(({ selectors }) => selectors.some((selector) => selector.startsWith(".action-menu") && selector.endsWith(":focus-visible")));

    expect(menuFocusRules.length).toBeGreaterThan(0);
    for (const rule of menuFocusRules) expect(rule.body, rule.selectors.join(", ")).not.toMatch(/outline:\s*(none|0)/);
    for (const control of [".action-menu button:focus-visible", ".action-menu input:focus-visible"]) {
      expect(rules.some(({ selectors, body }) => selectors.includes(control) && /outline:\s*2px solid var\(--ring\)/.test(body)), control).toBe(true);
    }
  });
});
