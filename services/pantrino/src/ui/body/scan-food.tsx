import type { Meal, FoodLibraryAction } from "@tools-platform/service/bodyshop-contract";
import { matchScannedIngredient, type ScannedIngredient } from "@tools-platform/service/kitchen-contract";
import { randomUUID } from "expo-crypto";
import { useRef, useState } from "react";
import { View } from "react-native";
import { mealAt } from "../../body/model";
import { bodyStore } from "../../body/store";
import { saveKitchenEdit, useBodyshop, useKitchen, useSync } from "../../state";
import { Button, Field, Press, T } from "../kit";
import { useLanguage, useText } from "../language";
import { EstimateFields, LIBRARY, MealPicker, rangeValue, validRange } from "./food-fields";
import { TEXT } from "./text";

export function ScanFood({ scan, day, initialMeal, onDone }: {
  scan: ScannedIngredient; day?: string; initialMeal?: Meal; onDone: (message: string) => void;
}) {
  const kitchen = useKitchen();
  const body = useBodyshop().snapshot;
  const { sync } = useSync();
  const text = useText(TEXT);
  const labels = useText(LIBRARY);
  const [name, setName] = useState(scan.name);
  const [eaten, setEaten] = useState("100");
  const [stock, setStock] = useState("100");
  const [meal, setMeal] = useState(initialMeal ?? mealAt(new Date()));
  const [range, setRange] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState(randomUUID);
  const de = useLanguage() === "de";
  const [approved, setApproved] = useState<string>();
  const [pending, setPending] = useState<Extract<FoodLibraryAction, { type: "scan.log" }>>();
  const sending = useRef(false);
  const amount = Number(eaten.replace(",", "."));
  const stockAmount = Number(stock.replace(",", "."));
  if (!kitchen) return <T>{labels.missing}</T>;
  const target = kitchen;
  const clean = name.trim().replace(/\s+/g, " ");
  let match;
  let conflict = false;
  try { match = matchScannedIngredient(target.kitchen.ingredients, { ...scan, name: clean }); }
  catch { conflict = true; }
  const key = JSON.stringify([match?.id, match?.nutrition, clean]);
  const needsReview = match && (!match.product || !scan.product);
  const ready = !!clean && clean.length <= 120 && !conflict && (!needsReview || approved === key) && !busy;
  const product = { ...scan, name: clean, confirmedId: match?.id };
  const canLog = body && amount > 0 && amount <= 100_000 && validRange(range) && scan.nutrition.kcal !== null;
  const canStock = stockAmount >= 0.001 && stockAmount <= 1_000_000;

  async function save(mode: "save" | "stock" | "log" | "both") {
    if (sending.current || (!ready && !pending)) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      if (mode === "log" || mode === "both") {
        if (!body) return;
        const action = pending ?? { type: "scan.log", requestId, kitchenId: target.kitchen.kitchen.id, scan: product,
          day: day ?? body.day, amount, meal, stock: mode === "both" ? stockAmount : undefined, time: null, range: rangeValue(range), notes } as const;
        const result = await bodyStore.act(action);
        if (!result.ok) {
          if (result.reason === "refused") {
            setPending(undefined);
            setRequestId(randomUUID());
          } else setPending(action);
          setError(result.message ?? (result.reason === "offline" ? text.needsConnection : text.failed));
          return;
        }
        void sync();
      } else {
        const saved = await saveKitchenEdit(target.kitchen.kitchen.id, { type: "ingredient.scan", createId: requestId, scan: product, stock: mode === "stock" ? stockAmount : undefined });
        if (!saved) { setError(text.failed); return; }
      }
      onDone(mode === "log" || mode === "both" ? text.logged(pending?.scan.name ?? clean) : labels.saved);
    } catch (error) {
      setError(error instanceof Error ? error.message : text.failed);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (pending) return <>
    <T accessibilityRole="alert">{error}</T>
    <T>{de ? "Speicherung unklar. Dieselben Mengen erneut senden, um eine doppelte Buchung zu vermeiden." : "Save unconfirmed. Retry these same amounts to avoid a duplicate."}</T>
    <T>{pending.scan.name} · {pending.day} · {labels.eaten} {pending.amount} {pending.scan.unit}</T>
    {pending.stock !== undefined && <T>{labels.stockAmount} {pending.stock} {pending.scan.unit}</T>}
    <Button label={de ? "Erneut versuchen" : "Retry original save"} disabled={busy} onPress={() => void save(pending.stock === undefined ? "log" : "both")} />
  </>;
  return <>
    <T>{labels.kitchen(kitchen.kitchen.kitchen.name)}</T>
    <T weight="medium">{text.name}</T>
    <Field accessibilityLabel={text.name} value={name} onChangeText={setName} placeholder={text.namePlaceholder} maxLength={200} />
    {clean.length > 120 && <T accessibilityRole="alert">{de ? "Maximal 120 Zeichen." : "Use up to 120 characters."}</T>}
    {conflict && <T accessibilityRole="alert">{de ? "Anderes Produkt mit diesem Namen. Ändere den Namen." : "Another product uses this name. Choose a different name."}</T>}
    <T muted>{[scan.product?.brand, scan.product?.quantity, scan.product?.code].filter(Boolean).join(" · ")}</T>
    <T>{text.per("100", scan.unit)} · {Object.entries(scan.nutrition).map(([key, value]) => `${text.nutrients[key as keyof typeof text.nutrients]} ${value ?? "?"}`).join(" · ")}</T>
    {match && <View style={{ gap: 4 }}>
      <T weight="medium">{de ? "Vorhandene Zutat" : "Existing ingredient"} · {match.name}</T>
      {Object.keys(text.nutrients).map(field => {
        const nutrient = field as keyof typeof scan.nutrition;
        const old = match.nutrition[nutrient];
        const value = scan.nutrition[nutrient] ?? old;
        return <T key={field}>{text.nutrients[nutrient]} {old ?? "?"} → {value ?? "?"}</T>;
      })}
      {needsReview && <Press accessibilityRole="checkbox" accessibilityState={{ checked: approved === key }}
        style={{ minHeight: 48, justifyContent: "center" }} onPress={() => setApproved(approved === key ? undefined : key)}>
        <T>{approved === key ? "☑" : "☐"} {de ? "Dieselbe Zutat aktualisieren" : "Update this same ingredient"}</T>
      </Press>}
    </View>}
    <T weight="medium">{labels.stockAmount} ({scan.unit})</T>
    <Field accessibilityLabel={labels.stockAmount} value={stock} onChangeText={setStock} inputMode="decimal" />
    {body && <>
      <T weight="medium">{labels.eaten} ({scan.unit})</T>
      <Field accessibilityLabel={labels.eaten} value={eaten} onChangeText={setEaten} inputMode="decimal" />
      <MealPicker meal={meal} onMeal={setMeal} />
      <EstimateFields range={range} onRange={setRange} notes={notes} onNotes={setNotes} />
    </>}
    {error ? <T accessibilityRole="alert">{error}</T> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Button tone="outline" label={labels.save} disabled={!ready} onPress={() => void save("save")} />
      <Button tone="outline" label={labels.stock} disabled={!ready || !canStock} onPress={() => void save("stock")} />
      {body && <>
        <Button label={text.log} disabled={!ready || !canLog} onPress={() => void save("log")} />
        <Button label={labels.both} disabled={!ready || !canLog || !canStock} onPress={() => void save("both")} />
      </>}
    </View>
  </>;
}
