import { lineMessages } from "./line-messages";
import { formatAmount, nutritionPerServing, scaledLines, type Recipe } from "@tools-platform/service/kitchen-contract";
import * as Crypto from "expo-crypto";
import { router, usePreventRemove } from "expo-router";
import { CalendarPlus, Pencil, Trash2, Utensils } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { type OpenKitchen, useBodyshop, useRecipeDrafts, saveRecipe } from "../../state";
import { SectionTitle, Button, byGroup, Empty, Field, GroupDot, type Notice, Screen, Sheet, Snackbar, Stepper, T, ToolbarButton } from "../kit";
import { type KitchenLanguage, useLanguage, useText } from "../language";
import { type DraftLine, draftLines, LineEditor, useResolveLines } from "../lines";
import { useColors } from "../theme";
import { RecipeMenu } from "../week/sheets";
import { fromRecipe } from "../../body/model";
import { LogSheet } from "../body/log-sheet";
import { recipeDraftError } from "./model";
import { useContentLayout } from "../responsive";

const en = {
  namePlaceholder: "e.g. lentil and chickpea curry",
  minutesPlaceholder: "e.g. 30",
  newRecipe: "New recipe",
  kcal: "kcal",
  protein: "Protein",
  carbs: "Carbs",
  fat: "Fat",
  minutes: (count: number) => `${count} min`,
  servings: (count: number) => count === 1 ? "1 serving" : `${count} servings`,
  servingsLabel: "Servings",
  allRecipes: "All recipes",
  edit: "Edit",
  plan: "Plan",
  log: "Log",
  ingredients: "Ingredients",
  perServing: "per serving",
  addNutrition: "Nutrition incomplete",
  noIngredients: "No ingredients yet",
  steps: "Steps",
  deleteConfirm: (name: string) => `Delete ${name}? It also leaves the week plan.`,
  deleteRecipe: "Delete recipe",
  cancel: "Cancel",
  saveRecipe: "Save recipe",
  editTitle: (name: string) => `Edit ${name}`,
  amountsHint: "Amounts are for the number of servings you set.",
  name: "Name",
  minutesLabel: "Minutes",
  newNames: "New names become new ingredients",
  stepsPlaceholder: "One step per line.\nDice the onions.\nFry them in olive oil.",
  ...lineMessages.en,
  nameRequired: "Give the recipe a name.",
  nameTooLong: "Use 120 characters or fewer for the recipe name.",
  nameInUse: "A recipe already has this name.",
  minutesInvalid: "Minutes must be a whole number from 1 to 10000.",
  missingRecipe: "This recipe is no longer in this kitchen."
};
const TEXT: Record<KitchenLanguage, typeof en> = {
  en,
  de: {
    namePlaceholder: "z. B. Linsen-Kichererbsen-Curry",
    minutesPlaceholder: "z. B. 30",
    newRecipe: "Neues Rezept",
    kcal: "kcal",
    protein: "Eiweiß",
    carbs: "Kohlenhydrate",
    fat: "Fett",
    minutes: (count: number) => `${count} Min.`,
    servings: (count: number) => count === 1 ? "1 Portion" : `${count} Portionen`,
    servingsLabel: "Portionen",
    allRecipes: "Alle Rezepte",
    edit: "Bearbeiten",
    plan: "Planen",
    log: "Eintragen",
    ingredients: "Zutaten",
    perServing: "pro Portion",
    addNutrition: "Nährwerte unvollständig",
    noIngredients: "Noch keine Zutaten",
    steps: "Zubereitung",
    deleteConfirm: (name: string) => `${name} löschen? Es verschwindet auch aus dem Wochenplan.`,
    deleteRecipe: "Rezept löschen",
    cancel: "Abbrechen",
    saveRecipe: "Rezept speichern",
    editTitle: (name: string) => `${name} bearbeiten`,
    amountsHint: "Die Mengen gelten für die Anzahl Portionen, die du einstellst.",
    name: "Name",
    minutesLabel: "Minuten",
    newNames: "Neue Namen werden zu neuen Zutaten",
    stepsPlaceholder: "Ein Schritt pro Zeile.\nZwiebeln würfeln.\nIn Olivenöl anbraten.",
    ...lineMessages.de,
    nameRequired: "Gib dem Rezept einen Namen.",
    nameTooLong: "Der Rezeptname darf höchstens 120 Zeichen haben.",
    nameInUse: "Ein Rezept hat bereits diesen Namen.",
    minutesInvalid: "Die Minuten müssen eine ganze Zahl von 1 bis 10000 sein.",
    missingRecipe: "Dieses Rezept ist nicht mehr in dieser Küche."
  }
};

function allRecipes() {
  router.navigate("/kitchen");
}

export function RecipePageContent({ data, recipeId, onClose = allRecipes, onSelect }: { data: OpenKitchen; recipeId: string; onClose?: () => void; onSelect?: (id: string) => void }) {
  const text = useText(TEXT);
  const [mode, setMode] = useState<"view" | "edit">("view");
  const recipe = data.kitchen.recipes.find((one) => one.id === recipeId);
  if (recipeId === "new") return <RecipeEditor data={data} onDone={onClose} onCreated={onSelect} />;
  if (!recipe) return <Screen title={text.allRecipes} actions={<Button label={text.allRecipes} onPress={onClose} />}><Empty title={text.missingRecipe} /></Screen>;
  if (mode === "edit") return <RecipeEditor data={data} recipe={recipe} onDone={() => setMode("view")} />;
  return <RecipeView data={data} recipe={recipe} onEdit={() => setMode("edit")} onClose={onClose} />;
}

function RecipeView({ data, recipe, onEdit, onClose }: { data: OpenKitchen; recipe: Recipe; onEdit: () => void; onClose: () => void }) {
  const { kitchen, change } = data;
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const layout = useContentLayout();
  const wide = layout.contentWidth >= 680;
  const [servings, setServings] = useState(recipe.servings);
  const [deleting, setDeleting] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [logging, setLogging] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const canLog = Boolean(useBodyshop().snapshot);
  const ingredients = new Map(kitchen.ingredients.map((one) => [one.id, one]));
  const groupOf = (id: string) => ingredients.get(id)?.section ?? "Other";
  const lines = byGroup(kitchen.kitchen.groups, scaledLines(recipe, servings), (line) => groupOf(line.ingredientId)).flatMap(([, group]) => group);
  const steps = recipe.instructions.split("\n").map((step) => step.trim()).filter(Boolean);
  const nutrition = nutritionPerServing(recipe, ingredients);

  return (
    <Screen title={recipe.name} facts={[recipe.minutes ? text.minutes(recipe.minutes) : "", text.servings(recipe.servings)].filter(Boolean).join(", ")}
      back={{ label: text.allRecipes, onPress: onClose }}
      floating={<Snackbar notice={notice} onUndo={change} onDone={() => setNotice(null)} />}
      toolbar={<>
        <ToolbarButton tone="outline" icon={Pencil} label={text.edit} onPress={onEdit} />
        {canLog ? <ToolbarButton tone="outline" icon={Utensils} label={text.log} onPress={() => setLogging(true)} /> : null}
        <ToolbarButton icon={CalendarPlus} label={text.plan} onPress={() => setPlanning(true)} />
      </>}>
      <View style={{ flexDirection: wide ? "row" : "column", gap: wide ? 24 : 16, alignItems: "flex-start" }}>
        <View style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border, width: wide && steps.length ? (layout.contentWidth - 24) / 2 : "100%" }]}>
          <View style={styles.row}>
            <SectionTitle label={text.ingredients} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <T muted style={{ fontSize: 13 }}>{text.servingsLabel}</T>
              <Stepper label={text.servingsLabel} value={servings} onValue={setServings} />
            </View>
          </View>
          {lines.length ? <View style={{ gap: 8 }}>{lines.map((line, index) => (
            <View key={line.ingredientId} style={[styles.line, index < lines.length - 1 && { borderBottomWidth: 1, borderStyle: "dashed", borderBottomColor: colors.border, paddingBottom: 8 }]}>
              <View style={{ flexGrow: 1, flexBasis: 140, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <GroupDot groups={kitchen.kitchen.groups} group={groupOf(line.ingredientId)} size={8} />
                <T style={{ flex: 1, fontSize: 14 }}>{line.ingredient}{line.note ? <T muted style={{ fontSize: 14 }}>, {line.note}</T> : null}</T>
              </View>
              <T weight="semibold" style={{ fontSize: 14 }}>{formatAmount(line.amount, line.unit, language)}</T>
            </View>
          ))}</View> : <T muted style={styles.body}>{text.noIngredients}</T>}
          {nutrition.kcal !== null ? <View style={{ backgroundColor: colors.muted, borderRadius: 12, padding: 12, gap: 8 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {([[text.kcal, nutrition.kcal, ""], [text.protein, nutrition.protein, " g"], [text.carbs, nutrition.carbs, " g"], [text.fat, nutrition.fat, " g"]] as const).map(([label, value, unit]) => (
                <View key={label} style={{ flexGrow: 1, flexBasis: 100, alignItems: "center", gap: 2 }}>
                  <T muted style={{ fontSize: 12, textAlign: "center" }}>{label}</T>
                  <T weight="semibold" style={{ fontSize: 18 }}>{value === null ? "?" : `${value}${unit}`}</T>
                </View>
              ))}
            </View>
            <T muted style={{ fontSize: 12, textAlign: "center" }}>{text.perServing}</T>
          </View> : lines.length ? <T muted style={{ fontSize: 12 }}>{text.addNutrition}</T> : null}
        </View>
        {steps.length > 0 && <View style={[{ gap: 12 }, wide ? { flex: 1 } : { width: "100%" }]}>
          <SectionTitle label={text.steps} />
          {steps.map((step, index) => <View key={index} style={{ flexDirection: "row", gap: 12 }}>
            <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: colors.muted }}><T weight="semibold" style={{ fontSize: 12 }}>{index + 1}</T></View>
            <T style={{ flex: 1, lineHeight: 24 }}>{step}</T>
          </View>)}
        </View>}
      </View>
      <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 8, alignItems: "flex-start" }}>
        <Button tone="destructive" icon={Trash2} label={text.deleteRecipe} onPress={() => setDeleting(true)} />
      </View>
      {logging ? <LogSheet initial={fromRecipe(recipe, ingredients)} onClose={() => setLogging(false)} notify={setNotice} /> : null}
      {planning ? <RecipeMenu recipe={recipe} data={data} onClose={() => setPlanning(false)} notify={setNotice} onRecipe /> : null}
      <Sheet open={deleting} onClose={() => setDeleting(false)} title={text.deleteRecipe} description={text.deleteConfirm(recipe.name)}
        footer={<><Button tone="ghost" label={text.cancel} onPress={() => setDeleting(false)} /><Button tone="destructive" label={text.deleteRecipe} onPress={() => {
          setDeleting(false);
          change({ type: "recipe.delete", id: recipe.id });
          onClose();
        }} /></>}><View /></Sheet>
    </Screen>
  );
}

function RecipeEditor({ data: { kitchen, change }, recipe, onDone, onCreated }: { data: OpenKitchen; recipe?: Recipe; onDone: () => void; onCreated?: (id: string) => void }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const drafts = useRecipeDrafts();
  const draftKey = kitchen.kitchen.id + "/" + (recipe?.id ?? "new");
  const [savedDraft] = useState(() => drafts.get(draftKey));
  const [name, setName] = useState(savedDraft?.name ?? recipe?.name ?? "");
  const [servings, setServings] = useState(savedDraft?.servings ?? recipe?.servings ?? 2);
  const [minutes, setMinutes] = useState(savedDraft?.minutes ?? (recipe?.minutes ? String(recipe.minutes) : ""));
  const [instructions, setInstructions] = useState(savedDraft?.instructions ?? recipe?.instructions ?? "");
  const [lines, setLines] = useState<DraftLine[]>(() => savedDraft?.lines ?? draftLines(recipe?.lines ?? [], language));
  const [error, setError] = useState<string>();
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const resolveLines = useResolveLines();
  const serialized = JSON.stringify([name, servings, minutes, instructions, lines]);
  const [initial] = useState(serialized);
  const [leaving, setLeaving] = useState(false);
  const dirty = !leaving && (!!savedDraft || serialized !== initial);
  useEffect(() => {
    if (dirty) drafts.set(draftKey, { name, minutes, servings, instructions, lines });
    else drafts.delete(draftKey);
  }, [dirty, draftKey, drafts, name, minutes, servings, instructions, lines]);
  const de = language === "de";
  function confirmExit(exit: () => void) {
    if (submitting.current) return;
    if (!dirty) return exit();
    Alert.alert(de ? "Änderungen verwerfen?" : "Discard changes?", undefined, [
      { text: text.cancel, style: "cancel" },
      { text: de ? "Verwerfen" : "Discard", style: "destructive", onPress: () => { drafts.delete(draftKey); setLeaving(true); allowExit(); exit(); } },
    ]);
  }
  const allowExit = usePreventRemove(dirty, ({ repeat }) => confirmExit(repeat));
  function cancel() { if (!saving) confirmExit(onDone); }

  async function save() {
    if (submitting.current) return;
    setError(undefined);
    const prepared = lines.map((line) => ({ ...line, name: line.name.trim().replace(/\s+/g, " ") }));
    const invalid = recipeDraftError(name, minutes, prepared, kitchen.recipes, recipe?.id);
    if (invalid) {
      const row = prepared.findIndex(line => (!line.name && (line.amount.trim() || line.note.trim())) || line.note.length > 200 || line.name.length > 120);
      return setError((row < 0 ? "" : `#${row + 1} · `) + text[invalid]);
    }
    const resolved = resolveLines(prepared, kitchen.ingredients, change);
    if (typeof resolved === "string") return setError(resolved);
    const createId = recipe ? undefined : Crypto.randomUUID();
    submitting.current = true;
    setSaving(true);
    const saved = await saveRecipe(kitchen.kitchen.id, { type: "recipe.save", id: recipe?.id, createId, name, servings, minutes: minutes ? Number(minutes) : null, instructions, lines: resolved }).catch(() => false);
    submitting.current = false;
    setSaving(false);
    if (!saved) return setError(de ? "Rezept nicht gespeichert. Bitte erneut versuchen." : "Recipe wasn’t saved. Try again.");
    drafts.delete(draftKey);
    allowExit();
    if (!createId) onDone();
    else if (onCreated) onCreated(createId);
    else router.replace({ pathname: "/kitchen/[recipeId]", params: { recipeId: createId } });
  }

  return (
    <Screen title={recipe ? text.editTitle(recipe.name) : text.newRecipe} back={{ label: text.allRecipes, onPress: cancel }}
      actions={<><Button tone="ghost" label={text.cancel} onPress={cancel} disabled={saving} /><Button label={text.saveRecipe} onPress={save} disabled={saving} /></>}>
      <View pointerEvents={saving ? "none" : "auto"} style={{ gap: 16 }}>
        <View style={styles.field}>
          <T weight="medium">{text.name}</T>
          <Field editable={!saving} accessibilityLabel={text.name} value={name} placeholder={text.namePlaceholder} maxLength={120} onChangeText={(value) => setName(value.replace(/\s*\n\s*/g, " "))} onSubmitEditing={save} />
        </View>
        <View style={styles.row}>
          <View style={styles.field}><T weight="medium">{text.servingsLabel}</T><Stepper label={text.servingsLabel} value={servings} onValue={value => { if (!submitting.current) setServings(value); }} /></View>
          <View style={[styles.field, { width: 110 }]}><T weight="medium">{text.minutesLabel}</T><Field editable={!saving} accessibilityLabel={text.minutesLabel} value={minutes} placeholder={text.minutesPlaceholder} keyboardType="number-pad" maxLength={5} onChangeText={(value) => setMinutes(value.replace(/\D/g, ""))} /></View>
        </View>
      </View>
      <View style={{ gap: 8 }}>
        <SectionTitle label={text.ingredients} help={[text.amountsHint, text.newNames].join(" ")} />
        <LineEditor disabled={saving} lines={lines} onLines={update => { if (!submitting.current) setLines(update); }} ingredients={kitchen.ingredients} groups={kitchen.kitchen.groups} />
      </View>
      <View style={styles.field}>
        <SectionTitle label={text.steps} />
        <Field editable={!saving} accessibilityLabel={text.steps} multiline value={instructions} placeholder={text.stepsPlaceholder} maxLength={20000} onChangeText={setInstructions} style={{ minHeight: 180, paddingVertical: 12, textAlignVertical: "top", lineHeight: 24 }} />
      </View>
      {error ? <T accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 14 }}>{error}</T> : null}
      <View style={{ alignItems: "flex-end" }}><Button label={text.saveRecipe} onPress={save} disabled={saving} /></View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 16 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  body: { fontSize: 14 },
  field: { gap: 6 }
});
