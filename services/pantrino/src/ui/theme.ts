import { useColorScheme } from "react-native";

export type PageKey = "today" | "week" | "shopping" | "kitchen" | "day" | "foods" | "weight" | "insights" | "train";

/** Colors copied from services/tools/app/styles.css, so the app looks like the web Kitchen in both themes. */
const dark = {
  background: "#000000",
  foreground: "#ffffff",
  card: "#080808",
  muted: "#151515",
  mutedForeground: "#ababab",
  border: "#252525",
  control: "#121212",
  controlBorder: "#4a4a4a",
  onPage: "#ffffff",
  destructive: "#ff7474",
  positive: "#6ee7b7",
  ripple: "rgba(255,255,255,0.14)",
  warning: "#fcd34d",
  /** Bodyshop pages use the Bodyshop hues from services/tools/app/styles.css. */
  page: { week: "#c4402b", shopping: "#1f7d47", kitchen: "#7343b5", today: "#c4402b", day: "#d4503b", foods: "#23935d", weight: "#2a6fbd", insights: "#7343b5", train: "#146965" },
  pageInk: { week: "#ff8a73", shopping: "#5fd08f", kitchen: "#c3a2f5", today: "#ff8a73", day: "#ef7d6b", foods: "#5cbf8a", weight: "#6fb0f0", insights: "#c3a2f5", train: "#69d7cd" },
  /** Bodyshop nutrient colors from services/tools/app/styles.css. */
  nutrient: { kcal: "#f2b85a", protein: "#6fb0f0", carbs: "#f2b85a", fat: "#e47ba6", fiber: "#5cbf8a" },
  groups: ["#ef7d6b", "#aebf55", "#d8a46c", "#5cbf8a", "#a8a29e", "#b38be0", "#63aee0", "#e47ba6"]
};

const light: typeof dark = {
  background: "#fafafa",
  foreground: "#171717",
  card: "#ffffff",
  muted: "#f3f3f3",
  mutedForeground: "#686868",
  border: "#dedede",
  control: "#ffffff",
  controlBorder: "#c4c4c4",
  onPage: "#ffffff",
  destructive: "#c73333",
  positive: "#047857",
  ripple: "rgba(0,0,0,0.10)",
  warning: "#b45309",
  page: dark.page,
  pageInk: dark.page,
  nutrient: { kcal: "#dc9415", protein: "#2a6fbd", carbs: "#dc9415", fat: "#c2477d", fiber: "#23935d" },
  groups: ["#d4503b", "#74841a", "#b0712c", "#23935d", "#78716c", "#8655c4", "#2a7fbd", "#c24a7d"]
};

export type Colors = typeof dark;

export const RADIUS = 12;
export const TYPE_SIZE = { page: 32, compactPage: 26, sheet: 20, section: 18, body: 15, meta: 14 } as const;
export const FONT = { regular: "InstrumentSans_400Regular", medium: "InstrumentSans_500Medium", semibold: "InstrumentSans_600SemiBold", bold: "InstrumentSans_700Bold" };

export type Scheme = "light" | "dark";

/** The app's theme. It follows the system and treats an unknown system theme as dark. */
export function useScheme(): Scheme {
  return useColorScheme() === "light" ? "light" : "dark";
}

export function useColors(): Colors {
  return colorsFor(useScheme());
}

export function colorsFor(scheme: Scheme): Colors {
  return scheme === "light" ? light : dark;
}

/** A food color mixed into the card surface, like `color-mix(in srgb, color percent%, card)` on the web. */
export function tint(color: string, percent: number, base: string): string {
  const [r1, g1, b1] = rgb(color);
  const [r2, g2, b2] = rgb(base);
  const mix = (a: number, b: number) => Math.round((a * percent + b * (100 - percent)) / 100).toString(16).padStart(2, "0");
  return `#${mix(r1, r2)}${mix(g1, g2)}${mix(b1, b2)}`;
}

/** The color of a food group, as on the web: its place in the kitchen's group order picks one of eight hues. */
export function groupColor(colors: Colors, groups: readonly string[], group: string): string {
  if (group === "Other") return colors.mutedForeground;
  let index = groups.indexOf(group);
  if (index === -1) index = [...group].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
  return colors.groups[index % 8]!;
}

/** A food color moved toward the text color, so small text in it stays readable. */
export function ink(color: string, colors: Colors): string {
  return tint(color, 72, colors.foreground);
}

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
