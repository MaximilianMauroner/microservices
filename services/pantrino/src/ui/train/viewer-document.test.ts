import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { viewerDocument, viewerPalette } from "./viewer-document";

vi.mock("react-native", () => ({ useColorScheme: () => null }));

const { studioDocument } = createRequire(import.meta.url)("../../../exercise-viewer/build.cjs") as { studioDocument: () => string };
const template = studioDocument();

describe("viewerDocument", () => {
  it("puts the app theme and the exercise into the built viewer page", () => {
    const page = viewerDocument(template, "squat", "dark", "de");
    expect(page).toContain('<html lang="de" data-theme="dark" style="--page:#000000;--text:#ffffff;');
    expect(page).toContain('<main data-exercise="squat">');
    expect(viewerDocument(template, "squat", "light", "en")).toContain('<html lang="en" data-theme="light"');
  });

  it("sets every color the viewer reads", () => {
    const read = new Set(template.match(/var\(--[a-z]+\)/g)?.map(use => use.slice(4, -1)));
    for (const scheme of ["light", "dark"] as const) {
      const set = new Set(viewerPalette(scheme).split(";").map(entry => entry.split(":")[0]));
      expect([...read].filter(name => !set.has(name))).toEqual([]);
    }
  });

  it("drops an exercise id that could break out of the attribute", () => {
    expect(viewerDocument(template, '"><script>', "dark", "en")).toContain('<main data-exercise="">');
  });

  it("fails loudly when the template loses an anchor", () => {
    expect(() => viewerDocument("<html>", "squat", "dark", "en")).toThrow('<html lang="en">');
  });
});
