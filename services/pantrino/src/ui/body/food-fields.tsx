import { MEALS, type Meal } from "@tools-platform/service/bodyshop-contract";
import { ChevronDown } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";
import { Field, Press, T, usePageColor } from "../kit";
import { useText } from "../language";
import { tint, useColors } from "../theme";
import { TEXT } from "./text";

export const LIBRARY = {
  en: {
    range: "Estimate range (±%, optional)", notes: "Private estimate notes", usual: "Often logged for this meal",
    edit: "Adjust ingredients for this entry", stock: "Add to stock", both: "Log and add to stock", stockAmount: "Amount to add to stock",
    eaten: "Amount eaten", kitchen: (name: string) => `Save the ingredient in ${name}. Only you see your diary entry.`,
    save: "Save ingredient", review: "Review template", convert: "Save recipe and remove template", recipeName: "Recipe name",
    convertIn: (name: string) => `These ingredients and the one-serving recipe will be visible in ${name}. Your previous diary entries keep their values.`,
    missing: "Choose an open kitchen to continue.", copied: "Recipe saved", invalidRange: "Enter a range between 0 and 500%.",
    defaults: "Edit food defaults", saved: "Ingredient saved", ingredient: "Ingredient", unknown: "Unknown",
    estimate: "Estimate range and notes", optional: "Optional",
  },
  de: {
    range: "Schätzbereich (±%, optional)", notes: "Private Notizen zur Schätzung", usual: "Oft für diese Mahlzeit eingetragen",
    edit: "Zutaten für diesen Eintrag anpassen", stock: "Zum Vorrat", both: "Eintragen und zum Vorrat", stockAmount: "Menge für den Vorrat",
    eaten: "Verzehrte Menge", kitchen: (name: string) => `Die Zutat wird in ${name} gespeichert. Nur du siehst deinen Tagebucheintrag.`,
    save: "Zutat speichern", review: "Vorlage prüfen", convert: "Rezept speichern und Vorlage entfernen", recipeName: "Rezeptname",
    convertIn: (name: string) => `Diese Zutaten und das Rezept für eine Portion werden in ${name} sichtbar. Deine bisherigen Tagebucheinträge behalten ihre Werte.`,
    missing: "Öffne zuerst eine Küche.", copied: "Rezept gespeichert", invalidRange: "Gib einen Bereich zwischen 0 und 500 % ein.",
    defaults: "Lebensmittel bearbeiten", saved: "Zutat gespeichert", ingredient: "Zutat", unknown: "Unbekannt",
    estimate: "Schätzbereich und Notizen", optional: "Optional",
  },
};

export function rangeValue(value: string) {
  return value.trim() ? Number(value.replace(",", ".")) / 100 : null;
}

export function validRange(value: string) {
  const number = rangeValue(value);
  return number === null || (number >= 0 && number <= 5);
}

export function EstimateFields({ range, notes, onRange, onNotes, disabled }: {
  disabled?: boolean;
  range: string; notes: string; onRange: (value: string) => void; onNotes: (value: string) => void;
}) {
  const text = useText(LIBRARY);
  return <>
    <T weight="medium">{text.range}</T>
    <Field editable={!disabled} accessibilityLabel={text.range} value={range} onChangeText={onRange} inputMode="decimal" placeholder="± %" />
    {!validRange(range) && <T accessibilityRole="alert">{text.invalidRange}</T>}
    <T weight="medium">{text.notes}</T>
    <Field editable={!disabled} accessibilityLabel={text.notes} value={notes} onChangeText={onNotes} maxLength={2000} multiline />
  </>;
}

/**
 * The estimate fields behind one row, so a quick entry shows no blank inputs. The row opens by itself when a range or
 * notes are already set, and stays open while the range is invalid, so the reason the entry cannot be saved stays visible.
 */
export function OptionalEstimate(props: Parameters<typeof EstimateFields>[0]) {
  const text = useText(LIBRARY);
  const colors = useColors();
  const { range, notes } = props;
  const [expanded, setExpanded] = useState(() => !!range.trim() || !!notes.trim());
  const open = expanded || !validRange(range);
  const summary = [range.trim() ? `± ${range.trim()} %` : "", notes.trim().split("\n")[0]].filter(Boolean).join(" · ");
  return <>
    <Press accessibilityRole="button" accessibilityLabel={text.estimate} accessibilityHint={summary || text.optional} accessibilityState={{ expanded: open }}
      onPress={() => setExpanded(!open)} style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <T weight="medium">{text.estimate}</T>
        <T muted numberOfLines={1} style={{ fontSize: 13 }}>{summary || text.optional}</T>
      </View>
      <ChevronDown size={20} color={colors.mutedForeground} style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }} />
    </Press>
    {open ? <EstimateFields {...props} /> : null}
  </>;
}

export function MealPicker({ meal, onMeal }: { meal: Meal; onMeal: (meal: Meal) => void }) {
  const text = useText(TEXT);
  const colors = useColors();
  const page = usePageColor();
  return <View accessibilityRole="radiogroup" accessibilityLabel={text.meal} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
    {MEALS.map((one) => <Press key={one} accessibilityRole="radio" accessibilityState={{ checked: meal === one }} onPress={() => onMeal(one)}
      style={{ minHeight: 48, paddingHorizontal: 8, alignItems: "center", justifyContent: "center", borderRadius: 24, borderWidth: 1.5,
        borderColor: meal === one ? page.hue : "transparent", backgroundColor: meal === one ? tint(page.hue, 14, colors.card) : colors.muted }}>
      <T weight={meal === one ? "semibold" : "medium"} style={{ fontSize: 14, color: meal === one ? page.ink : colors.foreground }}>{text.meals[one]}</T>
    </Press>)}
  </View>;
}
