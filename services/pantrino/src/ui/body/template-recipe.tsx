import { templateRecipe, type BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import { formatNumber, unitName } from "@tools-platform/service/kitchen-contract";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { View } from "react-native";
import { bodyStore } from "../../body/store";
import { useKitchen, useSync } from "../../state";
import { Button, Field, T } from "../kit";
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parts = snapshot.templates.find((meal) => meal.name === template)?.parts ?? [];
  const lines = templateRecipe(parts, snapshot.foods, kitchen?.kitchen.ingredients ?? []);
  async function convert() {
    if (!kitchen || busy || !lines.length) return;
    setBusy(true);
    const result = await bodyStore.act({ type: "template.convert", kitchenId: kitchen.kitchen.kitchen.id, requestId, day: snapshot.day, template, name: name.trim(), lines });
    setBusy(false);
    if (!result.ok) {
      if (result.reason === "refused") setRequestId(randomUUID());
      setError(result.message ?? (result.reason === "offline" ? text.needsConnection : text.failed));
      return;
    }
    void sync();
    onDone();
  }
  if (!kitchen) return <T>{labels.missing}</T>;
  return <>
    <T>{labels.convertIn(kitchen.kitchen.kitchen.name)}</T>
    <T weight="medium">{labels.recipeName}</T>
    <Field accessibilityLabel={labels.recipeName} value={name} onChangeText={setName} maxLength={200} />
    {lines.map((line) => <View key={line.name}>
      <T weight="medium">{line.name} · {formatNumber(line.amount, language)} {unitName(line.unit, language, line.amount)}</T>
      <T muted>{text.per(line.unit === "g" || line.unit === "ml" ? "100" : "1", unitName(line.unit, language, 1))} · {Object.entries(line.nutrition).map(([key, value]) => `${text.nutrients[key as keyof typeof text.nutrients]} ${value ?? "?"}`).join(" · ")}</T>
    </View>)}
    {error ? <T accessibilityRole="alert">{error}</T> : null}
    <Button label={labels.convert} disabled={!name.trim() || !lines.length || busy} onPress={() => void convert()} />
  </>;
}
