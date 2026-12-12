import { useTheme } from "../../platform/ui/components/theme-provider.js";

export function ThemeControl({ landing = false }: { landing?: boolean }) {
  const { theme: themeChoice, setTheme: setThemeChoice } = useTheme();
  return (
    <div className={landing ? "theme-control landing-theme" : "theme-control"}>
      <p>Theme</p>
      <div className="theme-options" role="group" aria-label="Color theme">
        {(["light", "dark", "system"] as const).map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={themeChoice === choice}
            onClick={() => setThemeChoice(choice)}
          >
            {choice.slice(0, 1).toUpperCase() + choice.slice(1)}
          </button>
        ))}
      </div>
    </div>
  );
}
