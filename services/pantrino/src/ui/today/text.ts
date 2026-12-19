import type { KitchenLanguage } from "../language";

const en = {
  title: "Today", tonight: "Next meal", finished: "All meals cooked", planDinner: "Plan dinner", noDinner: "No meals planned",
  recipe: "Recipe", change: "Change", cooked: "Cooked", useFirst: "Use first", tomorrow: "Tomorrow",
  toBuy: (count: number) => `Shopping · ${count} left`,
  more: (names: readonly string[], count: number) => `${names.join(", ")}${count > names.length ? ` and ${count - names.length} more` : ""}`,
  allBought: "Everything is at home.", thisWeek: "This week", nothingPlanned: "Nothing planned",
};
export const TEXT: Record<KitchenLanguage, typeof en> = {
  en,
  de: {
    title: "Heute", tonight: "Nächste Mahlzeit", finished: "Alle Mahlzeiten gekocht", planDinner: "Abendessen planen", noDinner: "Keine Mahlzeit geplant",
    recipe: "Rezept", change: "Ändern", cooked: "Gekocht", useFirst: "Zuerst verbrauchen", tomorrow: "Morgen",
    toBuy: (count: number) => `Einkauf · ${count} offen`,
    more: (names: readonly string[], count: number) => `${names.join(", ")}${count > names.length ? ` und ${count - names.length} weitere` : ""}`,
    allBought: "Alles ist im Vorrat.", thisWeek: "Diese Woche", nothingPlanned: "Nichts geplant",
  },
};
