import { useState, type ReactNode } from "react";
import { Button } from "../kit";
import { useLanguage } from "../language";

/** Use a query key to reset the visible page when a new search starts. */
export function Results<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) {
  const language = useLanguage();
  const [limit, setLimit] = useState(20);
  return <>
    {items.slice(0, limit).map(render)}
    {items.length > limit && <Button tone="outline"
      label={language === "de" ? `Mehr anzeigen (${limit} von ${items.length})` : `Show more (${limit} of ${items.length})`}
      onPress={() => setLimit(n => n + 20)} />}
  </>;
}
