import { expect, it, vi } from "vitest";
import { colorsFor } from "./theme";

vi.mock("react-native", () => ({}));

function luminance(hex: string) {
  const linear = (offset: number) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

it.each(["light", "dark"] as const)("keeps %s labels and controls legible", (scheme) => {
  const colors = colorsFor(scheme);
  for (const [page, hue] of Object.entries(colors.page)) {
    expect.soft(contrast(colors.onPage, hue), page).toBeGreaterThanOrEqual(4.5);
  }
  for (const [nutrient, hue] of Object.entries(colors.nutrient)) {
    expect.soft(contrast(hue, colors.card), nutrient).toBeGreaterThanOrEqual(4.5);
  }
  expect.soft(contrast(colors.controlBorder, colors.card), "control border").toBeGreaterThanOrEqual(3);
});
