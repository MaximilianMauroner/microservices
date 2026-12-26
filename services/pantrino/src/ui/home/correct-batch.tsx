import { BATCH_NUTRIENTS, manualBatch, type BatchNutrient, type BatchNutrition, type Leftover } from "@tools-platform/service/kitchen-contract";
import { bodyshopApi } from "../../sync/api";
import { canWeigh } from "../../sync/project";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { type OpenKitchen, useBodyshop, useKitchen } from "../../state";
import { TEXT as BODY_TEXT } from "../body/text";
import { Button, Field, Press, Sheet, T } from "../kit";
import { useLanguage, useText } from "../language";
import { useColors } from "../theme";
import { BATCH_TEXT } from "./batch-text";

const number = (input: string) => input.trim() ? Number(input.replace(",", ".")) : null;

export function CorrectBatch({ item, change, onClose }: { item: Leftover; change: OpenKitchen["change"]; onClose: () => void }) {
  const text = useText(BATCH_TEXT);
  const colors = useColors();
  const labels = useText(BODY_TEXT).nutrients;
  const diary = useBodyshop().snapshot;
  const [original] = useState(() => item.batch ?? manualBatch(item.servings));
  const [weight, setWeight] = useState(String(original.cookedGrams ?? ""));
  const [values, setValues] = useState(() => Object.fromEntries(BATCH_NUTRIENTS.map((key) => [key, String(original.perServing[key] ?? "")])) as Record<BatchNutrient, string>);
  const [updateMine, setUpdateMine] = useState(false);
  const de = useLanguage() === "de";
  const kitchenId = useKitchen()?.kitchen.kitchen.id;
  const [counts, setCounts] = useState<{ total: number; grams: number } | null>();
  useEffect(() => {
    if (!updateMine || !kitchenId) return;
    let active = true;
    setCounts(undefined);
    void bodyshopApi.batchEntries(kitchenId, item.id).then(
      result => { if (active) setCounts(result); }, () => { if (active) setCounts(null); });
    return () => { active = false; };
  }, [updateMine, kitchenId, item.id]);
  const cookedGrams = number(weight);
  const perServing = Object.fromEntries(BATCH_NUTRIENTS.map((key) => [key, number(values[key])])) as BatchNutrition;
  const valid = (cookedGrams === null || (Number.isFinite(cookedGrams) && cookedGrams > 0))
    && Object.values(perServing).every((value) => value === null || (Number.isFinite(value) && value >= 0));
  const tooLight = valid && !canWeigh(item, cookedGrams);
  return <Sheet open onClose={onClose} title={text.correct} description={item.name} footer={<Button label={text.save} disabled={!valid || tooLight || (updateMine && !counts)} onPress={() => {
    change({ type: updateMine && diary ? "batch.correctDiary" : "batch.correct", id: item.id, revision: original.revision, cookedGrams, perServing });
    onClose();
  }} />}>
    <T weight="medium">{text.weight}</T>
    <Field accessibilityLabel={text.weight} value={weight} onChangeText={setWeight} inputMode="decimal" />
    {tooLight ? <T accessibilityRole="alert" style={{ color: colors.destructive }}>{text.tooLight}</T> : null}
    <T weight="medium">{text.perPortion}</T>
    {BATCH_NUTRIENTS.map((key) => <View key={key} style={{ gap: 4 }}>
      <T>{labels[key]}</T>
      <Field accessibilityLabel={labels[key]} value={values[key]} placeholder="?" inputMode="decimal"
        onChangeText={(value) => setValues((previous) => ({ ...previous, [key]: value }))} />
    </View>)}
    {original.missing.map((one) => <T key={one.ingredient} muted>{one.ingredient} · {text.missing} · {one.nutrients.map((key) => labels[key]).join(", ")}</T>)}
    {diary ? <Press accessibilityRole="checkbox" accessibilityState={{ checked: updateMine }} onPress={() => { setCounts(undefined); setUpdateMine(!updateMine); }} style={{ minHeight: 48, justifyContent: "center" }}>
      <T>{updateMine ? "☑" : "☐"} {text.updateMine}</T>
    </Press> : null}
    {updateMine && <T accessibilityLiveRegion="polite">{counts
      ? (de ? "Einträge zum Aktualisieren" : "Entries to update") + " · " + (counts.total - (cookedGrams === null ? counts.grams : 0))
      : counts === null ? (de ? "Einträge nicht verfügbar. Option abwählen oder erneut versuchen." : "Entries unavailable. Uncheck this option or try again.")
      : de ? "Einträge laden …" : "Loading entries…"}</T>}
    {updateMine && cookedGrams === null && counts && counts.grams > 0 && <T>{counts.grams} {de ? "Einträge in Gramm bleiben unverändert." : "entries logged in grams will stay unchanged."}</T>}
  </Sheet>;
}
