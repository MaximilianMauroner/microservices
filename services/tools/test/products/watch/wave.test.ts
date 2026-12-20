import { describe, expect, it } from "vitest";
import { voicePath } from "../../../products/watch/wave.js";

describe("voice border", () => {
  it("raises the center of the top edge with loudness and caps peaks", () => {
    expect(voicePath(120, 90, 9, 0)).toContain("L60.00 0.00");
    expect(voicePath(120, 90, 9, 0.5)).toContain("L60.00 -1.50");
    expect(voicePath(120, 90, 9, 2)).toContain("L60.00 -3.00");
  });

  it("keeps the lower arc of a minimized avatar still", () => {
    const arc = (level: number) => voicePath(34, 34, "round", level).split("A")[1];
    expect(arc(0)).toMatch(/^17 17 0 1 1 .*Z$/);
    expect(arc(1)).toBe(arc(0));
  });

  it("waits for layout and handles narrow previews", () => {
    expect(voicePath(0, 0, "round", 1)).toBe("");
    expect(voicePath(16, 20, 9, 1)).not.toContain("NaN");
  });
});
