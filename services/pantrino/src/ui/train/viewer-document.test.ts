import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { viewerDocument } from "./viewer-document";

const { studioDocument } = createRequire(import.meta.url)("../../../exercise-viewer/build.cjs") as { studioDocument: () => string };
const template = studioDocument();

describe("viewerDocument", () => {
  it("puts the app theme and the exercise into the built viewer page", () => {
    const page = viewerDocument(template, "squat", "dark");
    expect(page).toContain('<html lang="en" data-theme="dark">');
    expect(page).toContain('<main data-exercise="squat">');
    expect(viewerDocument(template, "squat", "light")).toContain('data-theme="light"');
  });

  it("drops an exercise id that could break out of the attribute", () => {
    expect(viewerDocument(template, '"><script>', "dark")).toContain('<main data-exercise="">');
  });

  it("fails loudly when the template loses an anchor", () => {
    expect(() => viewerDocument("<html>", "squat", "dark")).toThrow('<html lang="en">');
  });
});
