import { addDays, UNSORTED_SECTION, useByStatus, weekStart } from "./domain.js";

export const KITCHEN_LANGUAGES = ["en", "de"] as const;
export type KitchenLanguage = (typeof KITCHEN_LANGUAGES)[number];
export const LANGUAGE_NAMES: Record<KitchenLanguage, string> = { en: "English", de: "Deutsch" };
/** Kitchen is used in Austria, so German dates use Austrian month names. */
export const LOCALES: Record<KitchenLanguage, string> = { en: "en-GB", de: "de-AT" };

const TEXT = {
  en: {
    thisWeek: "This week",
    nextWeek: "Next week",
    lastWeek: "Last week",
    range: (from: string, to: string) => `${from} to ${to}`,
    pastUseBy: (day: string) => `Past use-by (${day})`,
    useToday: "Use today",
    useTomorrow: "Use by tomorrow",
    useBy: (day: string) => `Use by ${day}`,
    other: "Other",
  },
  de: {
    thisWeek: "Diese Woche",
    nextWeek: "Nächste Woche",
    lastWeek: "Letzte Woche",
    range: (from: string, to: string) => `${from} bis ${to}`,
    pastUseBy: (day: string) => `Abgelaufen (${day})`,
    useToday: "Heute verbrauchen",
    useTomorrow: "Bis morgen verbrauchen",
    useBy: (day: string) => `Verbrauchen bis ${day}`,
    other: "Sonstiges",
  }
};

const DATE_FORMATS = Object.fromEntries(KITCHEN_LANGUAGES.map((language) => [language, {
  weekday: new Intl.DateTimeFormat(LOCALES[language], { weekday: "short", timeZone: "UTC" }),
  weekdayLong: new Intl.DateTimeFormat(LOCALES[language], { weekday: "long", timeZone: "UTC" }),
  dayMonth: new Intl.DateTimeFormat(LOCALES[language], { day: "numeric", month: "short", timeZone: "UTC" })
}])) as Record<KitchenLanguage, Record<"weekday" | "weekdayLong" | "dayMonth", Intl.DateTimeFormat>>;

export function dayParts(day: string, language: KitchenLanguage) {
  const date = new Date(`${day}T00:00:00Z`);
  const format = DATE_FORMATS[language];
  return { weekday: format.weekday.format(date), weekdayLong: format.weekdayLong.format(date), number: date.getUTCDate(), dayMonth: format.dayMonth.format(date) };
}

export function weekRange(start: string, language: KitchenLanguage): string {
  return TEXT[language].range(dayParts(start, language).dayMonth, dayParts(addDays(start, 6), language).dayMonth);
}

export function weekLabel(start: string, today: string, language: KitchenLanguage): string {
  const text = TEXT[language];
  const thisWeek = weekStart(today);
  if (start === thisWeek) return text.thisWeek;
  if (start === addDays(thisWeek, 7)) return text.nextWeek;
  if (start === addDays(thisWeek, -7)) return text.lastWeek;
  return weekRange(start, language);
}

export function useByLabel(useBy: string, today: string, language: KitchenLanguage): { text: string; urgent: boolean } {
  const text = TEXT[language];
  const parts = dayParts(useBy, language);
  const status = useByStatus(useBy, today);
  if (status === "past") return { text: text.pastUseBy(parts.dayMonth), urgent: true };
  if (status === "today") return { text: text.useToday, urgent: true };
  if (status === "tomorrow") return { text: text.useTomorrow, urgent: true };
  return { text: text.useBy(`${parts.weekday} ${parts.dayMonth}`), urgent: false };
}

/** The name to show for a group. Kitchens name their own groups, so only the fallback group is translated. */
export function groupLabel(group: string, language: KitchenLanguage): string {
  return group === UNSORTED_SECTION ? TEXT[language].other : group;
}
