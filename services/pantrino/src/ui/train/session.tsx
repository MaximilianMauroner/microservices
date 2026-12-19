import { exercises, type ExerciseId, type Workout } from "@tools-platform/service/bodyshop-contract";
import { bodyshopApi } from "../../sync/api";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Field, T } from "../kit";
import { useLanguage, useText } from "../language";
import { tint, useColors } from "../theme";
import { SetEditor } from "./set-editor";
import { setSummary } from "./history";
import { makeSet, nextStep, previousExercise, progression, stepsFor, type Draft } from "./model";
import { trainText } from "./text";

type Props = {
  draft: Draft; through?: string; history: readonly Workout[]; busy: boolean;
  correct: (next: Draft) => Promise<void>;
  demo: (id: ExerciseId) => void; update: (next: Draft | null) => void; finish: () => void;
};

export function Session(props: Props) {
  const { draft, history, busy, demo, update, finish } = props;
  const text = useText(trainText);
  const language = useLanguage();
  const colors = useColors();
  const next = nextStep(draft);
  const total = stepsFor(draft).reduce((count, step) => count + step.sets, 0);
  const recent = next ? progression(history, next.step) : null;
  const lookup = !recent && props.through ? next?.step.exercise : undefined;
  const [attempt, retry] = useState(0);
  const [older, setOlder] = useState<{ exercise: ExerciseId; through: string; workout?: Workout; failed?: boolean }>();
  const { through } = props;
  useEffect(() => {
    if (!lookup || !through) return;
    let cancelled = false;
    setOlder(undefined);
    void previousExercise(lookup, through, bodyshopApi.workouts, () => cancelled).then(workout => {
      if (!cancelled) setOlder({ exercise: lookup, through, workout });
    }, () => {
      if (!cancelled) setOlder({ exercise: lookup, through, failed: true });
    });
    return () => { cancelled = true; };
  }, [lookup, through, attempt]);
  const result = older?.exercise === lookup && older?.through === through ? older : undefined;
  const suggestion = recent ?? (next && result?.workout ? progression([result.workout], next.step) : null);
  const [last, setLast] = useState<{ exercise: ExerciseId; count: string; kg: string; rir: string } | null>(null);
  const [editing, edit] = useState<number>();
  const [invalid, setInvalid] = useState(false);
  const exercise = next?.step.exercise;
  const move = exercise ? exercises[exercise] : null;
  const form = exercise && next ? (last?.exercise === exercise ? last : {
    exercise, count: String(next.step.target), kg: suggestion?.last.kg?.toString().replace(".", language === "de" ? "," : ".") ?? "", rir: "",
  }) : null;

  return <View style={{ gap: 16 }}>
    <View style={{ gap: 8 }}><T weight="semibold">{text.progress} · {draft.sets.length} / {total} {text.sets}</T>
      <View accessibilityRole="progressbar" accessibilityLabel={text.progress} accessibilityValue={{ min: 0, now: draft.sets.length, max: total }}
        style={{ height: 8, borderRadius: 4, backgroundColor: colors.muted, overflow: "hidden" }}>
        <View style={{ height: 8, width: `${100 * draft.sets.length / total}%`, backgroundColor: colors.pageInk.train }} />
      </View>
    </View>
    {next && move && form ? <View style={{ gap: 12, padding: 16, borderRadius: 14, backgroundColor: tint(colors.pageInk.train, 8, colors.card) }}>
      <T muted>{text.set} {next.number} / {next.step.sets}</T>
      <T accessibilityRole="header" weight="semibold" style={{ fontSize: 24 }}>{move[language]}</T>
      <Button tone="outline" label={text.demo} onPress={() => demo(next.step.exercise)} />
      {lookup && !result && <T muted>{language === "de" ? "Letzten Satz suchen …" : "Finding your previous set…"}</T>}
      {result?.failed && <Button tone="outline" label={language === "de" ? "Verlauf erneut laden" : "Retry loading history"} onPress={() => retry(n => n + 1)} />}
      {suggestion && <T>{text.previous} · {setSummary(suggestion.last, language)}. {suggestion.addLoad ? text.increase : text.repeat}</T>}
      <View style={{ gap: 8 }}>
        {(["count", "kg", ...(move.unit === "reps" ? ["rir"] as const : [])] as const).map(key => {
          const label = key !== "count" ? text[key] : move.unit === "seconds" ? text.duration : text.count + (next.step.eachSide ? ` (${text.side})` : "");
          return <View key={key} style={{ gap: 4 }}><T>{label}</T><Field accessibilityLabel={label} value={form[key]}
            inputMode={key === "kg" ? "decimal" : "numeric"} editable={!busy}
            onChangeText={value => { setLast({ ...form, [key]: value }); setInvalid(false); }} /></View>;
        })}
      </View>
      {invalid && <T accessibilityLiveRegion="polite">{text.invalid}</T>}
      <Button label={text.log} disabled={busy} onPress={() => {
        const set = makeSet(form.exercise, form.count, form.kg, form.rir);
        if (!set) { setInvalid(true); return; }
        update({ ...draft, sets: [...draft.sets, set] });
      }} />
      {next.step.rest > 0 && <T muted>{text.rest} · {next.step.rest} {text.seconds}</T>}
    </View> : <T weight="semibold">{text.complete}</T>}
    {draft.sets.length > 0 ? <>
      <View style={{ gap: 4 }}><T weight="semibold">{text.setsLogged}</T>
        {draft.sets.map((set, index) => <Button key={index} tone="outline" disabled={busy} onPress={() => edit(index)}
          label={`${index + 1}. ${exercises[set.exercise][language]} · ${setSummary(set, language)} · ${language === "de" ? "Bearbeiten" : "Edit"}`} />)}
        {editing !== undefined && <SetEditor set={draft.sets[editing]!} close={() => edit(undefined)}
          save={next => props.correct({ ...draft, sets: draft.sets.map((set, i) => i === editing ? next : set) })} />}
      </View>
      <Button tone="outline" disabled={busy} label={text.undo}
        onPress={() => update({ ...draft, sets: draft.sets.slice(0, -1) })} />
      <Button disabled={busy} tone={next ? "outline" : "primary"} label={text.finish} onPress={finish} />
    </> : <Button tone="ghost" disabled={busy} label={text.discard} onPress={() => update(null)} />}
  </View>;
}
