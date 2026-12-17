import type { MoneyCategory } from "./money-enums.js";

export type MoneyCategorySwatch = Readonly<{ bg: string; fg: string }>;
export type MoneyCategoryTone = Readonly<{ light: MoneyCategorySwatch; dark: MoneyCategorySwatch }>;

/**
 * One tone per category. The 21 chromatic tones sit about 17° apart on the OKLCH hue wheel and
 * cycle through three tint depths, so hue neighbours also differ in lightness. Slate and neutral
 * stay grey for bookkeeping categories. Every foreground keeps at least 4.5:1 on its own fill in
 * both themes; `money-category-palette.test.ts` checks contrast and separation.
 */
export const MONEY_CATEGORY_TONES = {
  pink: { light: { bg: "#ffe5ec", fg: "#9f285a" }, dark: { bg: "#3c1a25", fg: "#ffabc4" } },
  rose: { light: { bg: "#ffd3d4", fg: "#971731" }, dark: { bg: "#552327", fg: "#fec3c4" } },
  red: { light: { bg: "#ffc2b3", fg: "#841a00" }, dark: { bg: "#6d3023", fg: "#fedcd3" } },
  rust: { light: { bg: "#ffe8db", fg: "#924402" }, dark: { bg: "#3b1e0b", fg: "#feb489" } },
  orange: { light: { bg: "#fed8af", fg: "#744700" }, dark: { bg: "#4c2d01", fg: "#ffc98d" } },
  amber: { light: { bg: "#eecf89", fg: "#5b4400" }, dark: { bg: "#584100", fg: "#ffe1a1" } },
  yellow: { light: { bg: "#f2efcc", fg: "#685f02" }, dark: { bg: "#2b2701", fg: "#d4cb73" } },
  lime: { light: { bg: "#d9e8b0", fg: "#4c5a01" }, dark: { bg: "#313b04", fg: "#cbdf8c" } },
  green: { light: { bg: "#b5e2a4", fg: "#235502" }, dark: { bg: "#2c501b", fg: "#c2f6ad" } },
  emerald: { light: { bg: "#d7f6df", fg: "#03703d" }, dark: { bg: "#0c2e1a", fg: "#8cdda7" } },
  jade: { light: { bg: "#adf0d9", fg: "#01614c" }, dark: { bg: "#034031", fg: "#83eccb" } },
  teal: { light: { bg: "#83e7df", fg: "#04534f" }, dark: { bg: "#04504c", fg: "#84fcf3" } },
  cyan: { light: { bg: "#cbf6fc", fg: "#006a74" }, dark: { bg: "#022c31", fg: "#62dcea" } },
  lagoon: { light: { bg: "#b2eafe", fg: "#005c73" }, dark: { bg: "#013c4c", fg: "#91e2ff" } },
  sky: { light: { bg: "#a7dafe", fg: "#034d73" }, dark: { bg: "#034a6f", fg: "#cce9fe" } },
  blue: { light: { bg: "#e2eefe", fg: "#0f5ab5" }, dark: { bg: "#142741", fg: "#a5cafe" } },
  indigo: { light: { bg: "#d6defe", fg: "#3b44a9" }, dark: { bg: "#2a315b", fg: "#c7d2fe" } },
  violet: { light: { bg: "#d2cbff", fg: "#4c2d95" }, dark: { bg: "#463b71", fg: "#e4e1fe" } },
  purple: { light: { bg: "#f3e7fe", fg: "#783ca0" }, dark: { bg: "#2e1e3b", fg: "#dcb4fe" } },
  orchid: { light: { bg: "#fbcffb", fg: "#7c2780" }, dark: { bg: "#49264a", fg: "#fabbfb" } },
  magenta: { light: { bg: "#ffbbe3", fg: "#7c0f5e" }, dark: { bg: "#652f52", fg: "#ffd8ee" } },
  slate: { light: { bg: "#dee7f2", fg: "#495a6b" }, dark: { bg: "#27313d", fg: "#c3d3e4" } },
  neutral: { light: { bg: "#dedede", fg: "#4d4d4d" }, dark: { bg: "#3d3d3d", fg: "#dedede" } },
} as const satisfies Record<string, MoneyCategoryTone>;

export type MoneyCategoryToneKey = keyof typeof MONEY_CATEGORY_TONES;

/** Warm tones for day-to-day living, cool tones for lifestyle, greens and teals for money movement. */
export const MONEY_CATEGORY_TONE_KEYS = {
  housing: "rust",
  groceries: "green",
  dining: "orange",
  transport: "sky",
  shopping: "magenta",
  health: "teal",
  personal_care: "rose",
  travel: "blue",
  subscriptions: "purple",
  software: "indigo",
  education: "violet",
  entertainment: "orchid",
  recreation: "lime",
  gifts: "pink",
  taxes: "red",
  fees: "amber",
  cash: "cyan",
  investments: "jade",
  income: "emerald",
  transfer: "lagoon",
  adjustment: "slate",
  other: "neutral",
  uncategorized: "yellow",
} as const satisfies Record<MoneyCategory, MoneyCategoryToneKey>;

export function moneyCategoryTone(category: MoneyCategory): MoneyCategoryTone {
  return MONEY_CATEGORY_TONES[MONEY_CATEGORY_TONE_KEYS[category]];
}

/** Inline custom properties read by `.money-category-badge` in app/styles.css. */
export function moneyCategoryToneStyle(category: MoneyCategory) {
  const tone = moneyCategoryTone(category);
  return {
    "--money-category-bg": tone.dark.bg,
    "--money-category-fg": tone.dark.fg,
    "--money-category-bg-light": tone.light.bg,
    "--money-category-fg-light": tone.light.fg,
  } as Record<string, string>;
}
