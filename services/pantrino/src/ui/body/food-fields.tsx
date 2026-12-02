import { MEALS, type Meal } from "@tools-platform/service/bodyshop-contract";
import { View } from "react-native";
import { Field, Press, T, usePageColor } from "../kit";
import { useText } from "../language";
import { useColors } from "../theme";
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
  },
  de: {
    range: "Schätzbereich (±%, optional)", notes: "Private Notizen zur Schätzung", usual: "Oft für diese Mahlzeit eingetragen",
    edit: "Zutaten für diesen Eintrag anpassen", stock: "Zum Vorrat", both: "Eintragen und zum Vorrat", stockAmount: "Menge für den Vorrat",
    eaten: "Verzehrte Menge", kitchen: (name: string) => `Die Zutat wird in ${name} gespeichert. Nur du siehst deinen Tagebucheintrag.`,
    save: "Zutat speichern", review: "Vorlage prüfen", convert: "Rezept speichern und Vorlage entfernen", recipeName: "Rezeptname",
    convertIn: (name: string) => `Diese Zutaten und das Rezept für eine Portion werden in ${name} sichtbar. Deine bisherigen Tagebucheinträge behalten ihre Werte.`,
    missing: "Öffne zuerst eine Küche.", copied: "Rezept gespeichert", invalidRange: "Gib einen Bereich zwischen 0 und 500 % ein.",
    defaults: "Lebensmittel bearbeiten", saved: "Zutat gespeichert", ingredient: "Zutat", unknown: "Unbekannt",
  },
};

export function rangeValue(value: string) {
  return value.trim() ? Number(value.replace(",", ".")) / 100 : null;
}

export function validRange(value: string) {
  const number = rangeValue(value);
  return number === null || (number >= 0 && number <= 5);
}

export function EstimateFields({ range, notes, onRange, onNotes }: {
  range: string; notes: string; onRange: (value: string) => void; onNotes: (value: string) => void;
}) {
  const text = useText(LIBRARY);
  return <>
    <T weight="medium">{text.range}</T>
    <Field accessibilityLabel={text.range} value={range} onChangeText={onRange} inputMode="decimal" placeholder="± %" />
    {!validRange(range) && <T accessibilityRole="alert">{text.invalidRange}</T>}
    <T weight="medium">{text.notes}</T>
    <Field accessibilityLabel={text.notes} value={notes} onChangeText={onNotes} maxLength={2000} multiline />
  </>;
}

export function MealPicker({ meal, onMeal }: { meal: Meal; onMeal: (meal: Meal) => void }) {
  const text = useText(TEXT);
  const colors = useColors();
  const { hue } = usePageColor();
  return <View accessibilityRole="radiogroup" accessibilityLabel={text.meal} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
    {MEALS.map((one) => <Press key={one} accessibilityRole="radio" accessibilityState={{ checked: meal === one }} onPress={() => onMeal(one)}
      style={{ minHeight: 48, paddingHorizontal: 14, justifyContent: "center", borderRadius: 22, backgroundColor: meal === one ? hue : colors.muted }}>
      <T weight="medium" style={{ fontSize: 14, color: meal === one ? "#ffffff" : colors.foreground }}>{text.meals[one]}</T>
    </Press>)}
  </View>;
}
