import { describe, expect, it } from "vitest";
import {
  MONEY_CATEGORY_TONE_KEYS,
  MONEY_CATEGORY_TONES,
  moneyCategoryTone,
} from "../../../products/money/money-category-palette.js";
import { MONEY_CATEGORIES } from "../../../products/money/money-enums.js";

function channel(hex: string, offset: number) {
  const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string) {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

/** OKLab, so the separation check measures perceived difference rather than raw RGB distance. */
function oklab(hex: string) {
  const [r, g, b] = [channel(hex, 1), channel(hex, 3), channel(hex, 5)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ] as const;
}

function distance(a: string, b: string) {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

describe("money category palette", () => {
  it("gives every category its own tone key", () => {
    const keys = MONEY_CATEGORIES.map((category) => MONEY_CATEGORY_TONE_KEYS[category]);
    expect(keys.every((key) => key in MONEY_CATEGORY_TONES)).toBe(true);
    expect(new Set(keys).size).toBe(MONEY_CATEGORIES.length);
  });

  it.each(["light", "dark"] as const)("gives every category a unique %s swatch", (theme) => {
    const swatches = MONEY_CATEGORIES.map((category) => {
      const tone = moneyCategoryTone(category)[theme];
      return `${tone.bg}/${tone.fg}`;
    });
    expect(new Set(swatches).size).toBe(MONEY_CATEGORIES.length);
  });

  it.each(["light", "dark"] as const)("keeps %s badge text at 4.5:1 or more", (theme) => {
    for (const category of MONEY_CATEGORIES) {
      const tone = moneyCategoryTone(category)[theme];
      expect(contrast(tone.bg, tone.fg), category).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(["light", "dark"] as const)("keeps %s badges visibly apart", (theme) => {
    for (const [index, a] of MONEY_CATEGORIES.entries()) {
      for (const b of MONEY_CATEGORIES.slice(index + 1)) {
        const [x, y] = [moneyCategoryTone(a)[theme], moneyCategoryTone(b)[theme]];
        const separation = Math.hypot(distance(x.bg, y.bg), distance(x.fg, y.fg));
        expect(separation, `${a} vs ${b}`).toBeGreaterThan(0.05);
      }
    }
  });
});
