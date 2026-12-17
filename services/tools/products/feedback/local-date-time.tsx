import { useEffect, useState } from "react";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import type { FeedbackLanguage } from "./domain.js";

const OPTIONS = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" } as const;
const localFormatters: Record<FeedbackLanguage, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat("en-GB", OPTIONS),
  de: new Intl.DateTimeFormat("de-DE", OPTIONS),
};

/**
 * An instant in the form's language. The server and the first client render use
 * the fixed Tools time zone so hydration matches; after mount it switches to the
 * viewer's own time zone.
 */
export function LocalDateTime({ value, language }: { value: string; language: FeedbackLanguage }) {
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime());
  const fallback = valid ? formatDateTime(date, language) : value;
  const [formatted, setFormatted] = useState(fallback);
  useEffect(() => {
    const current = new Date(value);
    setFormatted(Number.isNaN(current.getTime()) ? value : localFormatters[language].format(current));
  }, [language, value]);
  return <time dateTime={valid ? date.toISOString() : undefined}>{formatted}</time>;
}
