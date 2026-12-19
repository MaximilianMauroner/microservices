import { Results } from "../search/results";
import { sameName, type BodyshopAppSnapshot, type SavedFood } from "@tools-platform/service/bodyshop-contract";
import { formatNumber } from "@tools-platform/service/kitchen-contract";
import { BarChart3, Plus, ScanBarcode } from "lucide-react-native";
import { randomUUID } from "expo-crypto";
import { useRef, useState } from "react";
import { View } from "react-native";
import { fromSaved, fromScan, type Loggable } from "../../body/model";
import { bodyStore } from "../../body/store";
import { Button, Empty, Field, FloatingButton, type Notice, Press, Screen, SearchField, Sheet, Snackbar, T } from "../kit";
import { useLanguage, useText } from "../language";
import { Scanner } from "../scan/scanner";
import { useColors } from "../theme";
import { SavedFoodComparison } from "./food-charts";
import { HitRow, LogSheet, unitLabel } from "./log-sheet";
import { EstimateFields, LIBRARY, rangeValue, validRange } from "./food-fields";
import { TemplateRecipe } from "./template-recipe";
import { useKitchen } from "../../state";
import { search, searchIndex } from "../search/model";
import { CatalogProducts } from "../ingredients/catalog-products";
import { TEXT } from "./text";

/** The saved Bodyshop foods. A tap logs one; a new food can be typed or scanned from its package. */
export function Foods({ snapshot }: { snapshot: BodyshopAppSnapshot }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const [comparing, setComparing] = useState(false);
  const [query, setQuery] = useState("");
  const [logging, setLogging] = useState<Loggable>();
  const [editing, setEditing] = useState<SavedFood | "new">();
  const [template, setTemplate] = useState("");
  const [scanning, setScanning] = useState(false);
  const kitchen = useKitchen();
  const library = useText(LIBRARY);
  const index = searchIndex(kitchen?.kitchen ?? null, snapshot);
  const indexed = new Map(index.map((hit) => [hit.key, hit]));
  const [notice, setNotice] = useState<Notice | null>(null);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const foods = snapshot.foods.map((saved) => {
    const hit = indexed.get(saved.kitchenFoodKey ?? "");
    const current = hit?.loggable;
    const display = current ? { id: saved.id, name: current.name, brand: hit.brand, amount: current.per, unit: current.unit, nutrients: current.nutrients } : saved;
    return { saved, display };
  }).filter(({ display }) => words.every((word) => `${display.name} ${display.brand}`.toLowerCase().includes(word)));
  const savedKeys = new Set(foods.map(({ saved }) => saved.kitchenFoodKey));
  const matches = search(index.filter(hit => hit.product === "kitchen" && !savedKeys.has(hit.key)), query);
  const templates = snapshot.templates.filter(one => words.every(word => one.name.toLowerCase().includes(word)));

  return (
    <Screen title={text.foods}
      floating={<Snackbar notice={notice} onUndo={() => undefined} onDone={() => setNotice(null)} />}
      fab={<FloatingButton icon={Plus} label={text.newFood} onPress={() => setEditing("new")} />}>
      <SearchField value={query} onValue={setQuery} label={text.search} />
      {kitchen && <Button tone="outline" icon={ScanBarcode} label={text.scan} onPress={() => setScanning(true)} />}
      {query.trim() && !foods.length && !templates.length && !matches.length ? <View>
        <T muted>{language === "de" ? "Keine Treffer in deinen Lebensmitteln und Rezepten." : "No matches in your foods or recipes."}</T>
        <Button tone="ghost" label={language === "de" ? "Suche löschen" : "Clear search"} onPress={() => setQuery("")} />
      </View> : null}
      <Results key={query} items={matches} render={hit => <HitRow key={hit.key} hit={hit} onPress={() => setLogging(hit.loggable)} />} />
      {kitchen && query.trim().length >= 2 && <CatalogProducts query={query} onPick={(product) => setLogging(fromScan({ kind: "product", product }))} />}
      <Results key={"templates:" + query} items={templates} render={one =>
        <Button key={one.name} tone="outline" label={`${library.review} · ${one.name}`} onPress={() => setTemplate(one.name)} />} />
      {snapshot.foods.length ? <Button tone="outline" icon={BarChart3}
        label={comparing ? text.hideFoodComparison : text.compareFoods}
        onPress={() => setComparing(!comparing)} /> : null}
      {comparing ? <SavedFoodComparison foods={foods.map(({ display }) => display)} /> : null}
      {snapshot.foods.length ? <View style={{ gap: 2 }}>
        <Results key={query} items={foods} render={({ saved, display: food }) => (
          <View key={food.id} style={{ flexDirection: "row", alignItems: "center" }}><Press accessibilityRole="button" onPress={() => setLogging(indexed.get(saved.kitchenFoodKey ?? "")?.loggable ?? fromSaved(saved))}
            style={({ pressed }) => ({ flex: 1, minHeight: 56, justifyContent: "center", gap: 2, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 12, backgroundColor: pressed ? colors.muted : "transparent" })}>
            <T weight="medium">{food.name}</T>
            <T muted style={{ fontSize: 12 }}>
              {[food.brand, food.nutrients.kcal === null ? "" : `${formatNumber(food.nutrients.kcal, language)} ${text.kcal} ${text.per(formatNumber(food.amount, language), unitLabel(food.unit, language, food.amount))}`].filter(Boolean).join(" · ")}
            </T>
          </Press><Button tone="ghost" compact label={library.defaults} onPress={() => setEditing(saved)} /></View>
        )} />
      </View> : !query.trim() && <Empty title={text.noFoods} />}
      {logging ? <LogSheet initial={logging} onClose={() => setLogging(undefined)} notify={setNotice} /> : null}
      {editing ? <FoodSheet foods={snapshot.foods} existing={editing === "new" ? undefined : editing} onClose={() => setEditing(undefined)} notify={setNotice} /> : null}
      {scanning && <Scanner onResult={(scan) => setLogging(fromScan(scan))} onClose={() => setScanning(false)} />}
      {template && <Sheet open title={template} onClose={() => setTemplate("")}><TemplateRecipe template={template} snapshot={snapshot}
        onDone={() => { setTemplate(""); setNotice({ message: library.copied }); }} /></Sheet>}
    </Screen>
  );
}

const NUTRIENT_KEYS = ["kcal", "protein", "carbs", "fat", "fiber"] as const;
type Fields = Record<(typeof NUTRIENT_KEYS)[number], string>;

function FoodSheet({ foods, existing, onClose, notify }: { foods: readonly SavedFood[]; existing?: SavedFood; onClose: () => void; notify: (notice: Notice) => void }) {
  const text = useText(TEXT);
  const colors = useColors();
  const [name, setName] = useState(existing?.name ?? "");
  const [brand, setBrand] = useState(existing?.brand ?? "");
  const [per, setPer] = useState(String(existing?.amount ?? 100));
  const [unit, setUnit] = useState(existing?.unit ?? "g");
  const [fields, setFields] = useState<Fields>(() => Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, String(existing?.nutrients[key] ?? "")])) as Fields);
  const [range, setRange] = useState(existing?.range == null ? "" : String(existing.range * 100));
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [error, setError] = useState<string>();
  const number = (field: string) => field.trim() ? Number(field.replace(",", ".")) : null;
  const amount = number(per);
  const values = Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, number(fields[key])])) as Record<(typeof NUTRIENT_KEYS)[number], number | null>;
  const language = useLanguage();
  const clash = foods.find(food => food.id !== existing?.id && sameName(food.name, name));
  const ready = !clash && validRange(range) && name.trim() && unit.trim() && amount !== null && amount > 0 && values.kcal !== null && NUTRIENT_KEYS.every((key) => values[key] === null || (values[key]! >= 0 && values[key]! <= 10_000));

  const [send] = useState(() => bodyStore.actionSender(randomUUID));
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  async function save() {
    if (!ready || pending.current) return;
    pending.current = true;
    setSaving(true);
    const result = await send({
      type: "food.save", createOnly: !existing, id: existing?.id, range: rangeValue(range), notes, name: name.trim(), brand: brand.trim(), amount: amount!, unit: unit.trim(),
      nutrients: { kcal: values.kcal!, protein: values.protein, carbs: values.carbs, fat: values.fat, fiber: values.fiber },
    });
    pending.current = false;
    setSaving(false);
    if (result.ok) { notify({ message: text.foodSaved(name.trim()) }); onClose(); return; }
    setError(result.reason === "refused" ? result.message : result.reason === "offline" ? text.needsConnection : text.failed);
  }

  return (
    <Sheet open preventDismiss={saving} onClose={onClose} title={existing?.name ?? text.newFood}
      footer={<View style={{ width: "100%", flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <Button label={text.saveFood} disabled={!ready || saving} onPress={() => void save()} />
      </View>}>
      <View style={{ gap: 6 }}>
        <T weight="medium">{text.name}</T>
        <Field editable={!saving} accessibilityLabel={text.name} value={name} onChangeText={setName} placeholder={text.namePlaceholder} maxLength={200} />
        {clash && <T accessibilityRole="alert" style={{ color: colors.destructive }}>{[clash.name, clash.brand].filter(Boolean).join(" · ")} — {language === "de"
          ? "Schon gespeichert. Ergänze den Namen um die Marke oder bearbeite den vorhandenen Eintrag."
          : "Already saved. Add the brand to the name or edit the existing food."}</T>}
      </View>
      <View style={{ gap: 6 }}>
        <T weight="medium">{text.brand}</T>
        <Field editable={!saving} accessibilityLabel={text.brand} value={brand} onChangeText={setBrand} maxLength={200} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <T weight="medium">{text.perAmount}</T>
        <Field editable={!saving} accessibilityLabel={text.amount} value={per} onChangeText={setPer} inputMode="decimal" style={{ width: 90 }} />
        <Field editable={!saving} accessibilityLabel={text.unit} value={unit} onChangeText={setUnit} maxLength={40} style={{ width: 90 }} />
      </View>
      {NUTRIENT_KEYS.map((key) => (
        <View key={key} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <T style={{ flex: 1 }}>{text.nutrients[key]}</T>
          <Field editable={!saving} accessibilityLabel={text.nutrients[key]} value={fields[key]} onChangeText={(value) => setFields({ ...fields, [key]: value })} inputMode="decimal" placeholder="–" style={{ width: 110 }} />
          <T muted style={{ width: 32 }}>{key === "kcal" ? text.kcal : "g"}</T>
        </View>
      ))}
      {error ? <T accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</T> : null}
      <EstimateFields disabled={saving} range={range} notes={notes} onRange={setRange} onNotes={setNotes} />
    </Sheet>
  );
}
