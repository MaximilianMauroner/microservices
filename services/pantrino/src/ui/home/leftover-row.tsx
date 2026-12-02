import * as Crypto from "expo-crypto";
import type { Leftover } from "@tools-platform/service/kitchen-contract";
import { Check, Pencil, Trash2 } from "lucide-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";
import { type OpenKitchen, useBodyshop, useKitchen } from "../../state";
import { fromBatch } from "../../body/model";
import { LogSheet } from "../body/log-sheet";
import { BATCH_TEXT } from "./batch-text";
import { CorrectBatch } from "./correct-batch";
import type { QueuedAction } from "../../sync/model";
import { Button, LIST_MOTION, type Notice, T, useByLabel } from "../kit";
import { useLanguage, useText } from "../language";
import { RowMenu, SwipeRow } from "../swipe-row";
import { useColors } from "../theme";
import { TEXT } from "./text";

export function LeftoverRow({ leftover, today, change, notify }: { leftover: Leftover; today: string; change: OpenKitchen["change"]; notify: (notice: Notice) => void }) {
  const text = useText(TEXT);
  const batchText = useText(BATCH_TEXT);
  const [sheet, setSheet] = useState<"log" | "correct">();
  const diary = useBodyshop().snapshot;
  const kitchen = useKitchen();
  const language = useLanguage();
  const colors = useColors();
  const acted = useRef(false);
  const label = useByLabel(leftover.useBy, today, language);
  function run(action: Extract<QueuedAction, { type: "leftover.eat" | "leftover.remove" }>, message: string, canUndo: boolean) {
    if (acted.current) return;
    acted.current = true;
    const undoId = canUndo ? Crypto.randomUUID() : undefined;
    change({ ...action, undoId });
    notify({ message, undo: undoId ? [{ type: "leftover.restore", id: leftover.id, undoId, revision: leftover.batch?.revision ?? 1, preview: leftover }] : undefined });
  }
  const eat = () => run({ type: "leftover.eat", id: leftover.id, servings: Math.min(1, leftover.servings) }, text.ate(leftover.name), leftover.servings <= 1);
  const remove = () => run({ type: "leftover.remove", id: leftover.id }, text.thrownAway(leftover.name), true);
  return <Animated.View layout={LIST_MOTION} exiting={FadeOut.duration(140)} style={{ borderRadius: 16, overflow: "hidden" }}>
    <SwipeRow right={{ label: text.ateOne, icon: Check, color: colors.pageInk.kitchen, run: eat }} left={{ label: text.throwAway, icon: Trash2, color: colors.destructive, run: remove }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, padding: 12, backgroundColor: colors.card }}>
        <View style={{ flexGrow: 1, flexBasis: 150, gap: 2 }}>
          <T weight="medium">{leftover.name}</T>
          <T muted style={{ fontSize: 13 }}>{text.servings(leftover.servings)}</T>
          <T style={{ fontSize: 13, color: label.urgent ? colors.destructive : colors.mutedForeground }}>{label.text}</T>
        </View>
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Button tone="outline" label={text.ateOne} onPress={eat} />
          {diary ? <Button tone="outline" label={batchText.log} onPress={() => setSheet("log")} /> : null}
          <RowMenu name={leftover.name} actions={[{ label: batchText.correct, icon: Pencil, color: colors.foreground, run: () => setSheet("correct") }, { label: text.throwAway, icon: Trash2, color: colors.destructive, run: remove }]} />
        </View>
      </View>
    </SwipeRow>
    {sheet === "correct" ? <CorrectBatch item={leftover} change={change} onClose={() => setSheet(undefined)} /> : null}
    {sheet === "log" && kitchen && diary ? <LogSheet initial={fromBatch(kitchen.kitchen.kitchen.id, leftover)} day={diary.today}
      onClose={() => setSheet(undefined)} notify={notify} /> : null}
  </Animated.View>;
}
