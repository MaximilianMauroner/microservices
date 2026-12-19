import { Results } from "../search/results";
import { addDays, type Meal } from "@tools-platform/service/bodyshop-contract";
import { fieldNumber, formatNumber, unitName, type IngredientUnit, INGREDIENT_UNITS } from "@tools-platform/service/kitchen-contract";
import * as Crypto from "expo-crypto";
import { ScanBarcode } from "lucide-react-native";
import { type ReactNode, useRef, useState } from "react";
import { View } from "react-native";
import { bodyStore, useBody } from "../../body/store";
import { fromRecipe, fromScan, type Loggable, logAction, mealAt, scaled } from "../../body/model";
import { useKitchen } from "../../state";
import { Button, dayParts, StepNav, Field, type Notice, Press, SearchField, Sheet, T, usePageColor } from "../kit";
import { type KitchenLanguage, useLanguage, useText } from "../language";
import { Scanner } from "../scan/scanner";
import { search, type SearchHit, searchIndex, usualFoods } from "../search/model";
import { useColors } from "../theme";
import { LIBRARY, MealPicker, OptionalEstimate, rangeValue, validRange } from "./food-fields";
import { CatalogProducts } from "../ingredients/catalog-products";
import { ScanFood } from "./scan-food";
import { TemplateRecipe } from "./template-recipe";
import { BATCH_TEXT } from "../home/batch-text";
import { TEXT } from "./text";

/** How a unit reads to a person. Unknown Bodyshop units are written as saved. */
export function unitLabel(unit: string, language: KitchenLanguage, amount?: number): string {
  if (unit === "portion") {
    if (language === "de") return amount === 1 ? "Portion" : "Portionen";
    return amount === 1 ? "portion" : "portions";
  }
  return (INGREDIENT_UNITS as readonly string[]).includes(unit) ? unitName(unit as IngredientUnit, language, amount) : unit;
}

/** Where a loggable comes from, in words. */
export function useOrigin() {
  const text = useText(TEXT);
  const batch = useText(BATCH_TEXT);
  const estimate = useText({ en: "Private estimate · No stock change", de: "Private Schätzung · Keine Vorratsänderung" });
  return (food: Loggable) => ({ estimate, batch: batch.batch, bodyshop: text.fromBodyshop, recipe: text.fromRecipe, ingredient: text.fromIngredient, scan: text.fromScan })[food.origin];
}

/**
 * Logs food in Bodyshop. Without a food, it searches Bodyshop foods, Kitchen recipes, Kitchen ingredients, and recurring
 * meals, or scans a package. With a food, it asks how much and for which meal, and shows the values before it logs.
 */
export function LogSheet({ initial, meal: startMeal, day, onClose, notify }: {
  initial?: Loggable; meal?: Meal; day?: string; onClose: () => void; notify: (notice: Notice) => void;
}) {
  const text = useText(TEXT);
  const origin = useOrigin();
  const [food, setFood] = useState<Loggable | undefined>(initial);
  const [meal, setMeal] = useState(startMeal ?? mealAt(new Date()));
  const body = useBody();
  const language = useLanguage();
  const [selected, select] = useState(day);
  const logDay = selected ?? body.snapshot?.today;
  return (
    <Sheet open onClose={onClose} title={food?.name || text.logFood} description={food ? origin(food) : undefined}>
      {logDay && body.snapshot && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <T weight="semibold" style={{ flex: 1 }}>{logDay === body.snapshot.today ? text.today + " · " : ""}{dayParts(logDay, language).dayMonth} {logDay.slice(0, 4)}</T>
        <StepNav labels={[text.previousDay, text.nextDay]} canGoForward={logDay < body.snapshot.today} onStep={step => select(addDays(logDay, step))} />
      </View>}
      {!logDay ? <T muted>{text.loading}</T>
        : food?.scan ? <ScanFood scan={food.scan} day={logDay} initialMeal={meal} onDone={(message) => { notify({ message }); onClose(); }} />
        : food ? <Amount key={`${food.origin}:${food.name}`} food={food} meal={meal} day={logDay} onBack={initial ? undefined : () => setFood(undefined)} onClose={onClose} notify={notify} />
        : <Pick meal={meal} onMeal={setMeal} onFood={setFood} onClose={onClose} notify={notify} />}
    </Sheet>
  );
}

/** The search over both products. The scanner opens inside the sheet, since iOS shows no second modal beside an open one. */
function Pick({ meal, onMeal, onFood, onClose, notify }: { meal: Meal; onMeal: (meal: Meal) => void; onFood: (food: Loggable) => void; onClose: () => void; notify: (notice: Notice) => void }) {
  const text = useText(TEXT);
  const kitchen = useKitchen();
  const body = useBody();
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [template, setTemplate] = useState("");
  const labels = useText(LIBRARY);
  const batchText = useText(BATCH_TEXT);
  const index = searchIndex(kitchen?.kitchen ?? null, body.snapshot);
  const hits = query.trim() ? search(index, query) : usualFoods(index, body.snapshot, meal);
  if (template && body.snapshot) return <TemplateRecipe template={template} snapshot={body.snapshot}
    onDone={() => { notify({ message: labels.copied }); onClose(); }} />;

  return (
    <>
      <View style={{ flexDirection: "row", gap: 6 }}>
        <View style={{ flex: 1 }}><SearchField value={query} onValue={setQuery} label={text.search} /></View>
        {kitchen && <Button tone="outline" icon={ScanBarcode} accessibilityLabel={text.scan} onPress={() => setScanning(true)} />}
      </View>
      <MealPicker meal={meal} onMeal={onMeal} />
      {!query.trim() && index.some((hit) => hit.kind === "batch") ? <View>
        <T weight="medium">{batchText.leftovers}</T>
        {index.filter((hit) => hit.kind === "batch").slice(0, 5).map((hit) =>
          <HitRow key={hit.key} hit={hit} onPress={() => onFood(hit.loggable!)} />)}
      </View> : null}
      {!query.trim() && hits.length > 0 && <T weight="medium">{labels.usual}</T>}
      <View style={{ gap: 2 }}>
        <Results key={query} items={hits} render={hit => <HitRow key={hit.key} hit={hit} onPress={() => hit.loggable ? onFood(hit.loggable) : setTemplate(hit.id)} />} />
        {query.trim() && !kitchen && !hits.length ? <T muted style={{ padding: 16, textAlign: "center" }}>{text.noMatch(query.trim())}</T> : null}
      </View>
      {kitchen && !!query.trim() && <CatalogProducts query={query} empty={!hits.length && <T muted>{text.noMatch(query.trim())}</T>} onPick={(product) => onFood(fromScan({ kind: "product", product }))} />}
      {scanning ? <Scanner onResult={(result) => onFood(fromScan(result))} onClose={() => setScanning(false)} /> : null}
    </>
  );
}

/** One search hit: its name, where it comes from, and its calories. */
export function HitRow({ hit, onPress, action }: { hit: SearchHit; onPress: () => void; action?: ReactNode }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const origin = useOrigin();
  const food = hit.loggable;
  const kind = food ? origin(food) : text.recurringMeal;
  const kcal = food?.nutrients.kcal;
  const detail = [hit.brand, kind, kcal != null && food ? `${formatNumber(kcal, language)} ${text.kcal} ${text.per(formatNumber(food.per, language), unitLabel(food.unit, language, food.per))}` : ""].filter(Boolean).join(" · ");
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      <Press accessibilityRole="button" onPress={onPress}
        style={({ pressed }) => ({ flexGrow: 1, flexBasis: 160, minHeight: 52, justifyContent: "center", gap: 2, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 12, backgroundColor: pressed ? colors.muted : "transparent" })}>
        <T weight="medium">{hit.label}</T>
        <T muted style={{ fontSize: 12 }}>{detail}</T>
      </Press>
      {action}
    </View>
  );
}

function Amount({ food: initialFood, meal: startMeal, day, onBack, onClose, notify }: {
  food: Loggable; meal?: Meal; day: string; onBack?: () => void; onClose: () => void; notify: (notice: Notice) => void;
}) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const { hue } = usePageColor();
  const origin = useOrigin();
  const batchText = useText(BATCH_TEXT);
  const kitchen = useKitchen();
  const item = kitchen?.kitchen.kitchen.id === initialFood.batch?.kitchenId
    ? kitchen?.kitchen.leftovers.find((one) => one.id === initialFood.batch?.id) : undefined;
  const [grams, setGrams] = useState(false);
  const facts = item?.batch;
  const gramsPerPortion = facts?.cookedGrams ? facts.cookedGrams / facts.totalServings : null;
  const labels = useText(LIBRARY);
  const snapshot = useBody().snapshot;
  const defaults = initialFood.foodKey ? snapshot?.foods.find((one) => one.kitchenFoodKey === initialFood.foodKey) : undefined;
  const [adjusting, setAdjusting] = useState(false);
  const recipe = initialFood.recipe;
  const [amounts, setAmounts] = useState(() => recipe?.lines.map((line) => fieldNumber(line.amount, language)) ?? []);
  const quantities = amounts.map((value) => Number(value.replace(",", ".")));
  const validLines = !recipe?.lines.length || (amounts.every((value, i) => value.trim() && (quantities[i] === 0 || quantities[i]! >= 0.001) && quantities[i]! <= 1_000_000) && quantities.some((value) => value > 0));
  const recipeFood = recipe && initialFood.ingredients ? { ...initialFood, nutrients: fromRecipe({ ...recipe,
    lines: recipe.lines.map((line, i) => ({ ...line, amount: quantities[i]! })).filter((line) => line.amount > 0),
  }, initialFood.ingredients).nutrients } : initialFood;
  const food = { ...recipeFood, ...(grams && gramsPerPortion ? { unit: "g", per: gramsPerPortion } : {}), fiberRange: defaults?.fiberRange ?? recipeFood.fiberRange };
  const defaultRange = defaults?.range ?? food.range;
  const [range, setRange] = useState(defaultRange == null ? "" : fieldNumber(defaultRange * 100, language));
  const [notes, setNotes] = useState(defaults?.notes ?? food.notes ?? "");
  const [name, setName] = useState(food.name);
  const [amount, setAmount] = useState(() => fieldNumber(food.usual, language));
  const [meal, setMeal] = useState<Meal>(() => startMeal ?? mealAt(new Date()));
  const [kcal, setKcal] = useState("");
  const [save, setSave] = useState(false);
  const queuedBatch = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const value = Number(amount.replace(",", "."));
  const typedKcal = kcal.trim() ? Number(kcal.replace(",", ".")) : undefined;
  const unknownKcal = !initialFood.batch && food.nutrients.kcal === null;
  const ready = validLines && validRange(range) && (!initialFood.batch || (item && initialFood.batch.revision === (item.batch?.revision ?? 1) && value / food.per <= item.servings + 1e-9)) && name.trim().length > 0 && value > 0 && value <= 100_000 && (!unknownKcal || (typedKcal !== undefined && typedKcal >= 0 && typedKcal <= 20_000));
  const values = value > 0 ? scaled(food, value) : null;
  const energy = unknownKcal ? typedKcal : values?.kcal;
  const canSave = !initialFood.batch && !food.savedId && initialFood.nutrients.kcal !== null;

  const [act] = useState(() => bodyStore.actionSender(Crypto.randomUUID));
  const lastSaved = useRef<string | undefined>(undefined);
  const [duplicate, setDuplicate] = useState<{ key: string; id?: string }>();
  const [correction, setCorrection] = useState("");
  const corrected = Number(correction.replace(",", "."));
  const uncertain = language === "de" ? "Speichern nicht bestätigt. Ohne Änderungen erneut versuchen." : "Save not confirmed. Retry without changing the entry.";
  const action = logAction(food, { name, amount: value, meal, day, kcal: typedKcal, range: rangeValue(range), notes });
  const keepBoth = duplicate?.key === JSON.stringify(action);

  async function correctEarlier(id: string) {
    setBusy(true);
    setError(undefined);
    const result = await act({ type: "entry.correct", id, amount: corrected });
    setBusy(false);
    if (!result.ok) return setError(result.message ?? uncertain);
    notify({ message: language === "de" ? "Menge korrigiert" : "Amount corrected" });
    onClose();
  }

  async function log() {
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    if (initialFood.batch && kitchen && item) {
      if (queuedBatch.current) return;
      queuedBatch.current = true;
      kitchen.change({ type: "batch.log", revision: initialFood.batch.revision, id: item.id, day, time: null, meal, range: rangeValue(range), notes, amount: value, unit: grams ? "g" : "portion" });
      notify({ message: batchText.queued });
      onClose();
      return;
    }
    if (save && canSave && !keepBoth) {
      const libraryEdit = { type: "food.save" as const, createOnly: !defaults, id: defaults?.id, kitchenFoodKey: food.foodKey, name: name.trim(), amount: food.per, unit: food.unit,
        nutrients: { ...initialFood.nutrients, kcal: initialFood.nutrients.kcal! }, source: origin(food), range: rangeValue(range), notes };
      const key = JSON.stringify(libraryEdit);
      if (lastSaved.current !== key) {
        const saved = await act(libraryEdit);
        if (!saved.ok) { setBusy(false); setError(saved.message ?? uncertain); return; }
        lastSaved.current = key;
      }
    }
    const result = await act(keepBoth ? { ...action, repeat: true } : action);
    setBusy(false);
    if (result.ok) {
      if (result.repeated) {
        setCorrection("");
        setDuplicate({ key: JSON.stringify(action), id: result.id });
        return;
      }
      notify({ message: text.logged(name.trim()) });
      onClose();
      return;
    }
    setError(result.message ?? uncertain);
  }

  return (
    <>
      {!food.name || food.origin === "scan" ? <View style={{ gap: 6 }}>
        <T weight="medium">{text.name}</T>
        <Field accessibilityLabel={text.name} value={name} onChangeText={setName} placeholder={text.namePlaceholder} maxLength={200} />
      </View> : null}
      <View style={{ gap: 6 }}>
        <T weight="medium">{text.amount}</T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 8 }}>
          <Field accessibilityLabel={text.amount} value={amount} onChangeText={setAmount} inputMode="decimal"
            style={{ flexGrow: 1, flexBasis: 96, fontSize: 20, fontVariant: ["tabular-nums"] }} />
          {gramsPerPortion ? <UnitChoice grams={grams} onGrams={(useGrams) => {
            if (grams !== useGrams) setAmount(fieldNumber(Math.round(value * (useGrams ? gramsPerPortion : 1 / gramsPerPortion) * 1000) / 1000, language));
            setGrams(useGrams);
          }} /> : <T muted style={{ alignSelf: "center", minWidth: 32 }}>{unitLabel(food.unit, language, value)}</T>}
        </View>
      </View>
      {initialFood.batch && item && value > 0 ? <T muted>{ready
        ? `${language === "de" ? "Danach übrig" : "Remaining after logging"}: ${formatNumber(Math.max(0, item.servings - value / food.per), language)} ${unitLabel("portion", language)}`
        : `${language === "de" ? "Verfügbar" : "Available"}: ${formatNumber(item.servings, language)} ${unitLabel("portion", language)}`}</T> : null}
      {unknownKcal ? <View style={{ gap: 6 }}>
        <T muted style={{ fontSize: 12 }}>{text.kcalUnknown}</T>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Field accessibilityLabel={text.kcalFor} value={kcal} onChangeText={setKcal} inputMode="decimal" placeholder="–" style={{ width: 140 }} />
          <T muted>{text.kcal}</T>
        </View>
      </View> : null}
      {values && <View style={{ padding: 14, gap: 10, borderRadius: 12, backgroundColor: colors.muted }}>
        <T weight="semibold" style={{ fontSize: 28, fontVariant: ["tabular-nums"] }}>
          {energy == null ? "?" : formatNumber(Math.round(energy), language)} <T muted weight="medium">{text.kcal}</T>
        </T>
        <View style={{ height: 1, backgroundColor: colors.border }} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {(["protein", "carbs", "fat", "fiber"] as const).map(key => (
            <View key={key} style={{ flexGrow: 1, minWidth: 48, gap: 2 }}>
              <T muted style={{ fontSize: 13 }}>{text.nutrients[key]}</T>
              <T weight="semibold" style={{ fontSize: 17, fontVariant: ["tabular-nums"] }}>
                {values[key] === null ? "?" : `${formatNumber(Math.round(values[key]! * 10) / 10, language)} g`}
              </T>
            </View>
          ))}
        </View>
      </View>}
      {initialFood.batch && (!item || initialFood.batch.revision !== (item.batch?.revision ?? 1)) ? <T accessibilityRole="alert">{batchText.changed}</T> : null}
      {facts?.missing.map((one) => <T key={one.ingredient} muted>{one.ingredient} · {batchText.missing} · {one.nutrients.map((key) => text.nutrients[key]).join(", ")}</T>)}
      <MealPicker meal={meal} onMeal={setMeal} />
      {recipe && <Button tone="outline" label={labels.edit} onPress={() => setAdjusting(!adjusting)} />}
      {recipe && adjusting && recipe.lines.map((line, i) => <View key={line.ingredientId} style={{ gap: 4 }}>
        <T>{line.ingredient} ({unitLabel(line.unit, language)}, {recipe.servings} {unitLabel("portion", language, recipe.servings)})</T>
        <Field accessibilityLabel={line.ingredient} value={amounts[i]} inputMode="decimal" onChangeText={(next) => setAmounts((old) => old.map((one, j) => i === j ? next : one))} />
      </View>)}
      <OptionalEstimate range={range} notes={notes} onRange={setRange} onNotes={setNotes} />
      {canSave ? (
        <Press accessibilityRole="checkbox" accessibilityState={{ checked: save }} onPress={() => setSave(!save)} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 }}>
          <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: save ? 0 : 1.5, borderColor: colors.controlBorder, backgroundColor: save ? hue : "transparent" }} />
          <T style={{ flex: 1 }}>{text.saveToFoods}</T>
        </Press>
      ) : null}
      {keepBoth ? <>
        <T accessibilityRole="alert">{text.alreadyLogged(name.trim())}</T>
        {duplicate?.id ? <>
          <Field accessibilityLabel={text.amount} placeholder={`${language === "de" ? "Neue Menge" : "New amount"} (${unitLabel(food.unit, language)})`}
            value={correction} onChangeText={setCorrection} inputMode="decimal" />
          <Button tone="outline" label={language === "de" ? "Frühere Menge korrigieren" : "Correct earlier amount"}
            disabled={busy || !(corrected > 0 && corrected <= 100_000 && corrected !== value)} onPress={() => void correctEarlier(duplicate.id!)} />
        </> : null}
        <Button tone="ghost" label={language === "de" ? "Abbrechen" : "Cancel"} disabled={busy} onPress={onClose} />
      </> : null}
      {error ? <T accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</T> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
        {onBack ? <Button tone="ghost" label={text.back} onPress={onBack} /> : null}
        <Button wide label={keepBoth ? (language === "de" ? "Beide behalten" : "Keep both") : text.log} disabled={!ready || busy} onPress={() => void log()} />
      </View>
    </>
  );
}

/** Portions or grams for a cooked batch, as one control beside the amount it measures. */
function UnitChoice({ grams, onGrams }: { grams: boolean; onGrams: (grams: boolean) => void }) {
  const text = useText(TEXT);
  const batchText = useText(BATCH_TEXT);
  const colors = useColors();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={text.unit} style={{ flexDirection: "row", padding: 3, gap: 3, borderRadius: 15, backgroundColor: colors.muted }}>
      {[false, true].map((useGrams) => {
        const selected = grams === useGrams;
        return (
          <Press key={String(useGrams)} accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={() => onGrams(useGrams)}
            style={{ minHeight: 48, minWidth: 64, paddingHorizontal: 14, justifyContent: "center", alignItems: "center", borderRadius: 12, borderWidth: 1,
              borderColor: selected ? colors.controlBorder : "transparent", backgroundColor: selected ? colors.card : "transparent" }}>
            <T weight={selected ? "semibold" : "medium"} style={{ fontSize: 15, color: selected ? colors.foreground : colors.mutedForeground }}>{useGrams ? batchText.grams : batchText.portions}</T>
          </Press>
        );
      })}
    </View>
  );
}
