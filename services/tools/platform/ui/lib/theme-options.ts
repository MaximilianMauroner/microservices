import type { ThemePreference } from "../components/theme-provider.js";

/** Appearance choices shown wherever a tool lets people pick a theme. */
export const THEME_OPTIONS = [["light", "Light"], ["dark", "Dark"], ["system", "System"]] as const satisfies readonly (readonly [ThemePreference, string])[];
