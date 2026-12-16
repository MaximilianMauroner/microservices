import { describe, expect, it } from "vitest";
import { medianOf } from "../../../products/status/ui/tools-status.js";

describe("medianOf", () => {
  it("takes the middle value of an odd count", () => {
    expect(medianOf([100])).toBe(100);
    expect(medianOf([100, 200, 900])).toBe(200);
  });

  it("averages the two middle values of an even count", () => {
    expect(medianOf([100, 300])).toBe(200);
    expect(medianOf([10, 20, 31, 40])).toBe(26);
  });
});
