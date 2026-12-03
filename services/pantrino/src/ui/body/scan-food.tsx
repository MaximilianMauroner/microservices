import type { Meal } from "@tools-platform/service/bodyshop-contract";
import { matchScannedIngredient, type ScannedIngredient } from "@tools-platform/service/kitchen-contract";
import { randomUUID } from "expo-crypto";
import { useRef, useState } from "react";
import { View } from "react-native";
import { mealAt } from "../../body/model";
import { bodyStore } from "../../body/store";
import { useBodyshop, useKitchen, useSync } from "../../state";
import { Button, Field, T } from "../kit";
import { useText } from "../language";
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
  const sending = useRef(false);
  const amount = Number(eaten.replace(",", "."));
  const stockAmount = Number(stock.replace(",", "."));
  if (!kitchen) return <T>{labels.missing}</T>;
  const target = kitchen;
  const ready = !!name.trim() && !busy;
  const canLog = body && amount > 0 && amount <= 100_000 && validRange(range) && scan.nutrition.kcal !== null;
  const canStock = stockAmount > 0 && stockAmount <= 1_000_000;

  async function save(mode: "save" | "stock" | "log" | "both") {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const product = { ...scan, name: name.trim() };
      matchScannedIngredient(target.kitchen.ingredients, product);
      if (mode === "log" || mode === "both") {
        if (!body) return;
        const result = await bodyStore.act({ type: "scan.log", requestId, kitchenId: target.kitchen.kitchen.id, scan: product,
          day: day ?? body.day, amount, meal, stock: mode === "both" ? stockAmount : undefined, time: null, range: rangeValue(range), notes });
        if (!result.ok) {
          if (result.reason === "refused") setRequestId(randomUUID());
          setError(result.message ?? (result.reason === "offline" ? text.needsConnection : text.failed));
          return;
        }
        void sync();
      } else {
        target.change({ type: "ingredient.scan", createId: requestId, scan: product, stock: mode === "stock" ? stockAmount : undefined });
      }
      onDone(mode === "log" || mode === "both" ? text.logged(name.trim()) : labels.saved);
    } catch (error) {
      setError(error instanceof Error ? error.message : text.failed);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <>
    <T>{labels.kitchen(kitchen.kitchen.kitchen.name)}</T>
    <T weight="medium">{text.name}</T>
    <Field accessibilityLabel={text.name} value={name} onChangeText={setName} placeholder={text.namePlaceholder} maxLength={200} />
    <T muted>{[scan.product?.brand, scan.product?.quantity, scan.product?.code].filter(Boolean).join(" · ")}</T>
    <T>{text.per("100", scan.unit)} · {Object.entries(scan.nutrition).map(([key, value]) => `${text.nutrients[key as keyof typeof text.nutrients]} ${value ?? "?"}`).join(" · ")}</T>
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
