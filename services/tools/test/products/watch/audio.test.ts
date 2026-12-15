import { describe, expect, it } from "vitest";
import { duckFactor, readDuck } from "../../../products/watch/audio.js";

describe("movie volume while people talk", () => {
  it("reads saved settings and falls back to quieter-while-others-talk", () => {
    expect(readDuck(null)).toEqual({ when: "others", level: 0.3 });
    expect(readDuck("not json")).toEqual({ when: "others", level: 0.3 });
    expect(readDuck(JSON.stringify({ when: "anyone", level: 0.15 }))).toEqual({ when: "anyone", level: 0.15 });
    expect(readDuck(JSON.stringify({ when: "loud", level: 0.99 }))).toEqual({ when: "others", level: 0.3 });
  });

  it("lowers the movie only for the chosen talkers", () => {
    const others = { when: "others", level: 0.3 } as const;
    expect(duckFactor(others, true, false)).toBe(0.3);
    expect(duckFactor(others, false, true)).toBe(1);
    expect(duckFactor({ when: "anyone", level: 0.5 }, false, true)).toBe(0.5);
    expect(duckFactor({ when: "off", level: 0.3 }, true, true)).toBe(1);
  });
});
