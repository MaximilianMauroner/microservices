import { addDays, exercises, programs, type BodyshopAppSnapshot, type Workout, type WorkoutSet } from "@tools-platform/service/bodyshop-contract";
import { Pencil } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";
import { DayPlot } from "../body/day-plot";
import { SectionTitle, Button, dayParts, Empty, Press, T } from "../kit";
import { LOCALES, type KitchenLanguage, useLanguage, useText } from "../language";
import { useColors } from "../theme";
import { SetEditor } from "./set-editor";
import { trainText } from "./text";

export function setSummary(set: WorkoutSet, language: KitchenLanguage) {
  const text = trainText[language];
  const unit = exercises[set.exercise].unit === "seconds" ? text.seconds : text.reps;
  return [`${set.count} ${unit}`, set.kg !== null ? `${String(set.kg).replace(".", language === "de" ? "," : ".")} kg` : "", set.rir !== null ? `${set.rir} RIR` : ""].filter(Boolean).join(" · ");
}

export function History({ workouts, today, trends, pending, correct, loadOlder, conflicts, resolve }: {
  conflicts: Record<string, Workout>; resolve: (remote: Workout, keepDevice: boolean) => void;
  loadOlder?: () => Promise<void>;
  pending: readonly Workout[]; correct: (original: Workout, workout: Workout) => Promise<void>; workouts: readonly Workout[]; today: string; trends?: BodyshopAppSnapshot["trends"] }) {
  const [editing, edit] = useState<{ workout: Workout; index: number }>();
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function more() {
    setFailed(false);
    setLoading(true);
    try {
      if (workouts.length <= limit) await loadOlder?.();
      setLimit(n => n + 20);
    } catch { setFailed(true); }
    finally { setLoading(false); }
  }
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
    <SectionTitle label={text.totals} />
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
    {workouts.length > 0 && <SectionTitle label={text.historyWindow} />}
    {!workouts.length && <Empty title={text.historyNone} />}
    {[...workouts].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit).map(workout => {
      const conflict = pending.some(row => row.id === workout.id) ? conflicts[workout.id] : undefined;
      const exercise = workout.sets[0]!.exercise;
      const title = workout.program ? programs[workout.program][language] : exercises[exercise][language];
      return <View key={workout.id} style={{ gap: 8, padding: 14, borderRadius: 12, backgroundColor: colors.card }}>
        <T weight="semibold">{title}</T>
        {pending.some(one => one.id === workout.id) && <T muted>{text.pending} · {new Date(workout.startedAt).toLocaleTimeString(LOCALES[language])}</T>}
        <T muted>{dayParts(workout.day, language).dayMonth} {workout.day.slice(0, 4)} · {sets(workout.sets.length)}</T>
        {conflict && <>
          <T accessibilityRole="alert">{language === "de" ? "Zwei Versionen. Welche möchtest du behalten?" : "Two versions. Which one do you want to keep?"}</T>
          {[workout, conflict].map((version, index) => <View key={index} style={{ gap: 6 }}>
            <T weight="medium">{index === 0 ? (language === "de" ? "Auf diesem Gerät" : "On this device") : (language === "de" ? "Im Konto" : "In your account")}</T>
            {version.sets.map((set, i) => <T key={i}>{exercises[set.exercise][language]} · {setSummary(set, language)}</T>)}
            <Button tone="outline" label={index === 0 ? (language === "de" ? "Geräteversion behalten" : "Keep device version")
              : (language === "de" ? "Kontoversion behalten" : "Keep account version")} onPress={() => resolve(conflict, index === 0)} />
          </View>)}
        </>}
        <Button tone="outline" label={expanded === workout.id ? text.hideSets : text.showSets}
          onPress={() => setExpanded(expanded === workout.id ? null : workout.id)} />
        {expanded === workout.id && workout.sets.map((set, index) =>
          <Press key={index} accessibilityRole="button" accessibilityHint={language === "de" ? "Satz bearbeiten" : "Edit set"}
            style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8 }} onPress={() => edit({ workout, index })}>
            <T style={{ flex: 1 }}>{index + 1}. {exercises[set.exercise][language]} · {setSummary(set, language)}</T>
            <Pencil size={16} color={colors.mutedForeground} />
          </Press>)}
      </View>;
    })}
    {failed && <T accessibilityRole="alert">{language === "de" ? "Ältere Trainings konnten nicht geladen werden." : "Couldn’t load older workouts."}</T>}
    {(workouts.length > limit || loadOlder) && <Button tone="outline" disabled={loading}
      label={loading ? text.loading : failed ? text.tryAgain : language === "de" ? "Mehr anzeigen" : "Show more"} onPress={() => void more()} />}
    {editing && <SetEditor set={editing.workout.sets[editing.index]!} close={() => edit(undefined)}
      save={next => correct(editing.workout, { ...editing.workout, sets: editing.workout.sets.map((set, i) => i === editing.index ? next : set) })} />}
  </View>;
}
