import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

type Text = Record<string, unknown>;
const viewer = new URL("../../../exercise-viewer/", import.meta.url);
const script = (file: string, value: string): unknown => runInNewContext(`${readFileSync(new URL(file, viewer), "utf8")};(${value})`);
const { en, de } = script("viewer-text.js", "VIEWER_TEXT") as { en: Text; de: Text & { regions: Text; targets: Record<string, string[]>; phases: Record<string, string[][]> } };
const catalog = script("target-catalog.js", "({ regions, targets })") as { regions: string[][]; targets: Text };
const motionModule = new URL("motion.js", viewer).href;
const { MOTIONS } = await import(motionModule) as { MOTIONS: Record<string, { phases: unknown[] }> };

/** The keys and list lengths of a value, so two languages can be compared without their words. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, shape((value as Text)[key])]));
  return typeof value;
}

describe("exercise viewer text", () => {
  it("has every interface string in German", () => {
    const { regions, targets, phases, ...interfaceText } = de;
    expect(shape(interfaceText)).toEqual(shape(en));
  });

  it("names every muscle group and target in German", () => {
    expect(Object.keys(de.regions).sort()).toEqual(catalog.regions.map(([id]) => id).sort());
    expect(Object.keys(de.targets).sort()).toEqual(Object.keys(catalog.targets).sort());
    for (const [name, does] of Object.values(de.targets)) expect(name && does).toBeTruthy();
  });

  it("has a German name and cue for every phase of every motion", () => {
    expect(Object.keys(de.phases).sort()).toEqual(Object.keys(MOTIONS).sort());
    for (const [id, motion] of Object.entries(MOTIONS)) expect(de.phases[id]?.length, id).toBe(motion.phases.length);
  });
});
