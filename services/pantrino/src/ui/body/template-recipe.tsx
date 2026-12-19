import { templateRecipe, type FoodLibraryAction, type BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import { formatNumber, unitName } from "@tools-platform/service/kitchen-contract";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { View } from "react-native";
import { bodyStore } from "../../body/store";
import { useKitchen, useSync } from "../../state";
import { Button, Field, Press, T } from "../kit";
import { useLanguage, useText } from "../language";
import { LIBRARY } from "./food-fields";
import { TEXT } from "./text";

export function TemplateRecipe({ template, snapshot, onDone }: { template: string; snapshot: BodyshopAppSnapshot; onDone: () => void }) {
  const kitchen = useKitchen();
  const { sync } = useSync();
  const language = useLanguage();
  const labels = useText(LIBRARY);
  const text = useText(TEXT);
  const [name, setName] = useState(template);
  const [requestId, setRequestId] = useState(randomUUID);
  const [pending, setPending] = useState<Extract<FoodLibraryAction, { type: "template.convert" }>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = snapshot.templates.find(meal => meal.name === template);
  const versions = selected?.versions ?? [];
  const parts = selected?.parts ?? [];
  const de = language === "de";
  const [approved, setApproved] = useState<string>();
  const versionKey = JSON.stringify([template, versions]);
  const remove = approved === versionKey;
  const clean = name.trim().replace(/\s+/g, " ");

  const lines = templateRecipe(parts, snapshot.foods, kitchen?.kitchen.ingredients ?? []);
  const valid = !!selected?.versions && clean.length > 0 && clean.length <= 120 && lines.length > 0;
  async function convert() {
    if (!kitchen || busy || (!valid && !pending)) return;
    setBusy(true);
    const action = pending ?? { type: "template.convert", kitchenId: kitchen.kitchen.kitchen.id, requestId, day: snapshot.day, template, name: clean, lines, removeVersions: remove ? [...versions] : undefined } as const;
    const result = await bodyStore.act(action);
    setBusy(false);
    if (!result.ok) {
      if (result.reason === "refused") {
        setPending(undefined);
        setRequestId(randomUUID());
      } else setPending(action);
      setError(result.message ?? (result.reason === "offline" ? text.needsConnection : text.failed));
      return;
    }
    void sync();
    onDone();
  }
  if (!kitchen) return <T>{labels.missing}</T>;
  if (pending) return <>
    <T accessibilityRole="alert">{error}</T>
    <T>{pending.name} · {pending.day}</T>
    <T>{pending.removeVersions ? labels.convert : de ? "Vorlage behalten" : "Keep template"}</T>
    <Button label={de ? "Speicherung erneut versuchen" : "Retry original save"} disabled={busy} onPress={() => void convert()} />
  </>;
  return <>
    <T>{labels.convertIn(kitchen.kitchen.kitchen.name)}</T>
    {!selected?.versions && <T accessibilityRole="alert">{de ? "Vorlagen vor dem Speichern aktualisieren." : "Refresh templates before saving."}</T>}
    <T muted>{de ? "Vorschau für" : "Preview for"} {snapshot.day}</T>
    <T weight="medium">{labels.recipeName}</T>
    <Field editable={!busy} accessibilityLabel={labels.recipeName} value={name} onChangeText={setName} maxLength={120} />
    {clean.length > 120 && <T accessibilityRole="alert">{de ? "Maximal 120 Zeichen." : "Use up to 120 characters."}</T>}
    {lines.map((line) => <View key={line.name}>
      <T weight="medium">{line.name} · {formatNumber(line.amount, language)} {unitName(line.unit, language, line.amount)}</T>
      <T muted>{text.per(line.unit === "g" || line.unit === "ml" ? "100" : "1", unitName(line.unit, language, 1))} · {Object.entries(line.nutrition).map(([key, value]) => `${text.nutrients[key as keyof typeof text.nutrients]} ${value ?? "?"}`).join(" · ")}</T>
    </View>)}
    {error ? <T accessibilityRole="alert">{error}</T> : null}
    {versions.length > 0 && <View style={{ gap: 4 }}>
      <T muted>{de ? "Versionen ab" : "Versions effective from"} {versions.join(", ")}</T>
      <Press accessibilityRole="checkbox" accessibilityState={{ checked: remove }} disabled={busy} onPress={() => setApproved(remove ? undefined : versionKey)}
        style={{ minHeight: 48, justifyContent: "center" }}>
        <T>{remove ? "☑" : "☐"} {de ? "Alle Vorlagenversionen nach dem Speichern entfernen" : "Remove all template versions after saving"}</T>
      </Press>
    </View>}
    <Button label={remove ? labels.convert : de ? "Rezept speichern und Vorlage behalten" : "Save recipe and keep template"} disabled={!valid || busy} onPress={() => void convert()} />
  </>;
}
