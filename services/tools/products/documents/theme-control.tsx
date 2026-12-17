import { useTheme } from "../../platform/ui/components/theme-provider.js";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { THEME_OPTIONS } from "../../platform/ui/lib/theme-options.js";

/** The Documents theme picker. It shares Settings' options and arrow-key behaviour through Segmented. */
export function ThemeControl({ landing = false }: { landing?: boolean }) {
  const { theme: themeChoice, setTheme: setThemeChoice } = useTheme();
  return (
    <div className={landing ? "theme-control landing-theme" : "theme-control"}>
      <p>Theme</p>
      <Segmented label="Color theme" options={THEME_OPTIONS} value={themeChoice} onValue={setThemeChoice} />
    </div>
  );
}
