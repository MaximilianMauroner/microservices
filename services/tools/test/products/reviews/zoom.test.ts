import { describe, expect, it } from "vitest";
import { containedWidth, readingZoom, startWidth, zoomLimits } from "../../../products/reviews/zoom.js";

const phone = { width: 390, height: 640 }, desktop = { width: 1400, height: 800 };

describe("the size a picture starts with", () => {
  it("shows a phone screenshot and a desktop page whole", () => {
    expect(startWidth({ width: 1170, height: 2532 }, phone)).toBeCloseTo(295.7, 1);
    expect(startWidth({ width: 1440, height: 900 }, phone)).toBe(390);
    expect(startWidth({ width: 1170, height: 2532 }, desktop)).toBeCloseTo(369.7, 1);
  });
  it("lets a long page fill the width, because all of it would be a thin line", () => {
    const page = { width: 1170, height: 9000 };
    expect(containedWidth(page, phone)).toBeLessThan(90);
    expect(startWidth(page, phone)).toBe(390);
    expect(startWidth(page, desktop)).toBe(900);
  });
  it("never makes a small picture larger", () => expect(startWidth({ width: 220, height: 72 }, phone)).toBe(220));
});

it("goes in far enough to read, and out until all of a long page is in sight", () => {
  expect(readingZoom({ width: 1440, height: 900 }, phone)).toBeCloseTo(3.69, 2);
  expect(readingZoom({ width: 9000, height: 300 }, phone)).toBe(8);
  expect(readingZoom({ width: 1170, height: 2532 }, phone)).toBe(2.5);
  const page = { width: 1170, height: 9000 }, [least, most] = zoomLimits(page, phone);
  expect(startWidth(page, phone) * least).toBeCloseTo(containedWidth(page, phone));
  expect(most).toBe(6);
  expect(zoomLimits({ width: 1440, height: 900 }, phone)[0]).toBe(1);
});
