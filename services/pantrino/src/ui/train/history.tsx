import { addDays, exercises, programs, type BodyshopAppSnapshot, type Workout, type WorkoutSet } from "@tools-platform/service/bodyshop-contract";
import { useState } from "react";
import { View } from "react-native";
import { DayPlot } from "../body/day-plot";
import { Button, dayParts, Empty, T } from "../kit";
import { LOCALES, type KitchenLanguage, useLanguage, useText } from "../language";
import { useColors } from "../theme";
import { trainText } from "./text";

export function setSummary(set: WorkoutSet, language: KitchenLanguage) {
  const text = trainText[language];
  const unit = exercises[set.exercise].unit === "seconds" ? text.seconds : text.reps;
  return [`${set.count} ${unit}`, set.kg !== null ? `${set.kg} kg` : "", set.rir !== null ? `${set.rir} RIR` : ""].filter(Boolean).join(" · ");
}

export function History({ workouts, today, trends }: { workouts: readonly Workout[]; today: string; trends?: BodyshopAppSnapshot["trends"] }) {
  const [selected, setSelected] = useState(6);
  const [expanded, setExpanded] = useState<string | null>(null);
  const language = useLanguage();
  const text = useText(trainText);
  const colors = useColors();
  const points = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i - 6);
    return { day, value: workouts.reduce((count, workout) => count + (workout.day === day ? workout.sets.length : 0), 0) };
  });
  const point = points[selected]!;
  const day = trends?.find(row => row.day === point.day);
  const number = new Intl.NumberFormat(LOCALES[language], { maximumFractionDigits: 1 });
  const sets = (count: number) => count + " " + (count === 1 ? text.oneSet : text.sets);
  return <View style={{ gap: 14 }}>
    <T weight="semibold" style={{ fontSize: 20 }}>{text.totals}</T>
    <T>{dayParts(point.day, language).dayMonth} · {sets(point.value)}</T>
    <DayPlot points={points} selected={selected} onSelect={setSelected} label={text.chart}
      format={value => sets(value ?? 0)} color={colors.pageInk.train} />
    {trends && <View style={{ padding: 14, gap: 8, backgroundColor: colors.card, borderRadius: 12 }}>
      <T weight="semibold">{text.dayLog} · {dayParts(point.day, language).dayMonth}</T>
      {([[text.calories, day?.kcal, "kcal"], [text.protein, day?.protein, "g"], [text.sleep, day?.sleep, "h"]] as const).map(([label, amount, unit]) =>
        <View key={label} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
          <T muted>{label}</T><T weight="medium">{amount == null ? text.missing : number.format(amount) + " " + unit}</T>
        </View>)}
    </View>}
    <T weight="semibold" style={{ fontSize: 20 }}>{text.historyWindow}</T>
    {!workouts.length && <Empty title={text.historyNone} body={text.historyEmpty} />}
    {[...workouts].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(workout => {
      const exercise = workout.sets[0]!.exercise;
      const title = workout.program ? programs[workout.program][language] : exercises[exercise][language];
      return <View key={workout.id} style={{ gap: 8, padding: 14, borderRadius: 12, backgroundColor: colors.card }}>
        <T weight="semibold">{title}</T>
        <T muted>{dayParts(workout.day, language).dayMonth} · {sets(workout.sets.length)}</T>
        <Button tone="outline" label={expanded === workout.id ? text.hideSets : text.showSets}
          onPress={() => setExpanded(expanded === workout.id ? null : workout.id)} />
        {expanded === workout.id && workout.sets.map((set, index) =>
          <T key={index}>{index + 1}. {exercises[set.exercise][language]} · {setSummary(set, language)}</T>)}
      </View>;
    })}
  </View>;
}
