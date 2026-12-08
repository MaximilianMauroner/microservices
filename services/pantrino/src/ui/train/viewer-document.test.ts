import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { DEMO_BODIES, demoBody, viewerDocument, viewerPalette } from "./viewer-document";

vi.mock("react-native", () => ({ useColorScheme: () => null }));

const { studioDocument } = createRequire(import.meta.url)("../../../exercise-viewer/build.cjs") as { studioDocument: () => string };
const template = studioDocument();

describe("viewerDocument", () => {
  it("puts the app theme and the exercise into the built viewer page", () => {
    const page = viewerDocument(template, "squat", "dark", "de");
    expect(page).toContain('<html lang="de" data-theme="dark" style="--page:#000000;--text:#ffffff;');
    expect(page).toContain('<main data-exercise="squat" data-body="male-average">');
    expect(viewerDocument(template, "squat", "light", "en")).toContain('<html lang="en" data-theme="light"');
  });

  it("sets every color the viewer reads", () => {
    const read = new Set(template.match(/var\(--[a-z]+\)/g)?.map(use => use.slice(4, -1)));
    for (const scheme of ["light", "dark"] as const) {
      const set = new Set(viewerPalette(scheme).split(";").map(entry => entry.split(":")[0]));
      expect([...read].filter(name => !set.has(name))).toEqual([]);
    }
  });

  it("passes the body type and falls back to male-average", () => {
    expect(viewerDocument(template, "squat", "dark", "en", "female-heavier")).toContain('<main data-exercise="squat" data-body="female-heavier">');
    expect(demoBody('"><script>')).toBe("male-average");
    expect(demoBody(null)).toBe("male-average");
  });

  it("offers only body types the model has", () => {
    const glb = gunzipSync(readFileSync(new URL("../../../exercise-viewer/athlete.glb.gz", import.meta.url)));
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { meshes: { extras?: { targetNames?: string[] } }[] };
    // Hair and brows carry only their own sex's body types; "female-heavier~1" is a flattening target.
    const bodies = new Set(gltf.meshes.flatMap(mesh => (mesh.extras?.targetNames ?? []).filter(name => /^(female|male)-[a-z]+$/.test(name))));
    expect([...bodies, "male-average"].sort()).toEqual([...DEMO_BODIES].sort());
  });

  it("drops an exercise id that could break out of the attribute", () => {
    expect(viewerDocument(template, '"><script>', "dark", "en")).toContain('<main data-exercise="" data-body="male-average">');
  });

  it("fails loudly when the template loses an anchor", () => {
    expect(() => viewerDocument("<html>", "squat", "dark", "en")).toThrow('<html lang="en">');
  });
});
