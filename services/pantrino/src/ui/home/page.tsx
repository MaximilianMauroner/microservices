import { parseStockAmount, formatAmount, type StockItem } from "@tools-platform/service/kitchen-contract";
import { randomUUID } from "expo-crypto";
import { Check, Info, Plus, Utensils } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { OpenKitchen } from "../../state";
import type { QueuedAction } from "../../sync/model";
import { SectionTitle, Button, Empty, FloatingButton, groupLabel, GroupLabel, GroupList, Press, Screen, Snackbar, T, type Notice, useKitText } from "../kit";
import { useLanguage, useText } from "../language";
import { groupColor, tint, useColors } from "../theme";
import { IngredientSheet } from "../ingredients/ingredient-sheet";
import { RowMenu, type SwipeAction, SwipeRow } from "../swipe-row";
import { AddLeftoverSheet, AddStockSheet, AmountSheet } from "./sheets";
import { LeftoverRow } from "./leftover-row";
import { LocalModeNotice } from "../local-mode-notice";
import { TEXT } from "./text";
import { pantryShelves } from "./view";
import { compareText } from "../../compare";

type OpenSheet = { type: "stock" } | { type: "leftover" } | { type: "ingredient"; id: string } | { type: "amount"; item: StockItem };
type StockChange = Extract<QueuedAction, { type: "stock.set" | "stock.subtract" | "stock.add" }>;
type Run = (action: StockChange, title: string, undo: StockChange) => void;

export function Pantry(data: OpenKitchen & { top?: React.ReactNode }) {
  const { kitchen, today, change } = data;
  const text = useText(TEXT);
  const kitText = useKitText();
  const language = useLanguage();
  const colors = useColors();
  const [sheet, setSheet] = useState<OpenSheet>();
  const [notice, setNotice] = useState<Notice | null>(null);
  const leftovers = [...kitchen.leftovers].sort((a, b) => compareText(a.useBy, b.useBy));
  const stockConflict = language === "de" ? "Bestand geändert. Prüfe die aktuelle Menge." : "Stock changed. Check the current amount.";
  function stale(action: QueuedAction) {
    if (action.type !== "stock.set" || !action.expected) return false;
    const current = kitchen.stock.find(row => row.ingredientId === action.ingredientId);
    return kitchen.ingredients.find(row => row.id === action.ingredientId)?.unit !== action.expected.unit ||
      Math.abs((current?.amount ?? 0) - action.expected.amount) >= 1e-7;
  }
  const run: Run = (action, title, undo) => {
    if (stale(action)) return setNotice({ message: stockConflict });
    const operationId = randomUUID();
    change({ ...action, operationId });
    setNotice({ message: title, undo: [{ ...undo, undoOf: operationId }] });
  };
  const viewing = sheet?.type === "ingredient" ? kitchen.ingredients.find((one) => one.id === sheet.id) : undefined;
  const empty = !kitchen.stock.length && !leftovers.length;
  const addLeftover = <Button tone="outline" icon={Utensils} label={text.addLeftover} onPress={() => setSheet({ type: "leftover" })} />;
  const sizing = sheet?.type === "amount" ? sheet.item : undefined;
  return (
    <Screen top={data.top}
      title={kitText.tabs.kitchen[0]}
      floating={<Snackbar notice={notice?.undo?.some(stale) ? { message: stockConflict } : notice} onUndo={change} onDone={() => setNotice(null)} />}
      fab={!empty && <FloatingButton icon={Plus} label={text.addToStock} onPress={() => setSheet({ type: "stock" })} />}
    >
      <LocalModeNotice />
      {empty ? <Empty title={text.nothingInStock}>
        <Button icon={Plus} label={text.addToStock} onPress={() => setSheet({ type: "stock" })} />
        {addLeftover}
      </Empty> : <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          {leftovers.length > 0 && <SectionTitle label={text.useFirst} />}
          {addLeftover}
        </View>
        {leftovers.map((leftover) => <LeftoverRow key={`${leftover.id}:${leftover.servings}`} leftover={leftover} today={today} change={change} notify={setNotice} />)}
      </View>}
      {kitchen.stock.length > 0 && <View accessibilityLabel={text.stock} style={{ gap: 16 }}>
        {pantryShelves(kitchen).filter(({ items }) => items.length).map(({ section, items }) => {
          const color = groupColor(colors, kitchen.kitchen.groups, section);
          return (
            <View key={section}>
              <GroupLabel color={color} count={items.length}>
                {groupLabel(section, language)}
              </GroupLabel>
              <GroupList color={color}>
                {items.map((item) => (
                  <StockRow
                    key={item.ingredientId}
                    item={item}
                    background={tint(color, 11, colors.card)}
                    run={run}
                    onAmount={() => setSheet({ type: "amount", item })}
                    onOpen={() => setSheet({ type: "ingredient", id: item.ingredientId })}
                  />
                ))}
              </GroupList>
            </View>
          );
        })}
      </View>}
      {sheet?.type === "stock" ? (
        <AddStockSheet {...data} onClose={() => setSheet(undefined)} />
      ) : null}
      {sheet?.type === "leftover" ? <AddLeftoverSheet {...data} onClose={() => setSheet(undefined)} /> : null}
      {sizing ? (
        <AmountSheet key={sizing.ingredientId} item={sizing} onClose={() => setSheet(undefined)}
          onSave={(amount) => run({ type: "stock.set", ingredientId: sizing.ingredientId, amount: parseStockAmount(amount), expected: { unit: sizing.unit, amount: sizing.amount } }, text.updated(sizing.ingredient), { type: "stock.set", ingredientId: sizing.ingredientId, amount: sizing.amount, expected: { unit: sizing.unit, amount: parseStockAmount(amount) } })} />
      ) : null}
      {viewing ? (
        <IngredientSheet key={viewing.id} kitchen={kitchen} change={data.change} existing={viewing} newName="" onClose={() => setSheet(undefined)} />
      ) : null}
    </Screen>
  );
}

function StockRow({ item, background, run, onAmount, onOpen }: { item: StockItem; background: string; run: Run; onAmount: () => void; onOpen: () => void }) {
  const language = useLanguage();
  const colors = useColors();
  const text = useText(TEXT);
  const usedUp = () =>
    run({ type: "stock.subtract", ingredientId: item.ingredientId, amount: item.amount, unit: item.unit }, text.usedUpToast(item.ingredient), {
      type: "stock.add", unit: item.unit,
      ingredientId: item.ingredientId,
      amount: item.amount,
    });
  const used: SwipeAction = { label: text.usedUp, icon: Check, color: colors.pageInk.kitchen, run: usedUp };
  const details: SwipeAction = { label: text.details, icon: Info, color: colors.foreground, run: onOpen };
  return (
    <SwipeRow right={used}>
      <View style={[styles.line, { backgroundColor: background }]}>
        <Press
          accessibilityRole="button"
          accessibilityLabel={`${item.ingredient}, ${formatAmount(item.amount, item.unit, language)}`}
          accessibilityHint={text.amountOf(item.ingredient)}
          accessibilityActions={[{ name: "usedUp", label: text.usedUpAria(item.ingredient) }]}
          onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "usedUp") usedUp(); }}
          onPress={onAmount}
          style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
        >
          <T weight="medium" style={{ flexGrow: 1, flexBasis: 150 }}>{item.ingredient}</T>
          <T weight="semibold" style={{ fontSize: 15 }}>{formatAmount(item.amount, item.unit, language)}</T>
        </Press>
        <RowMenu name={item.ingredient} actions={[used, details]} />
      </View>
    </SwipeRow>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", paddingRight: 4 },
  row: { flex: 1, minHeight: 56, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, paddingLeft: 14, paddingVertical: 8 },
});
