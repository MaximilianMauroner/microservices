import { bodyshopAction, coachingTargets, type BodyshopAction, type WeeklyCheckIn } from "@tools-platform/service/bodyshop-contract";
import { useState } from "react";
import { View } from "react-native";
import { bodyStore } from "../../body/store";
import { Button, Field, Press, Sheet, T } from "../kit";
import { LOCALES, useLanguage, useText } from "../language";
import { useColors } from "../theme";
import { TEXT } from "./text";

const COPY = {
  en: {
    title: "Weekly check-in", set: "Set a goal", editGoal: "Edit goal", newGoal: "Set a new goal", save: "Save goal",
    kg: "Target weight (kg)", date: "Goal date (YYYY-MM-DD)", weekday: "Check-in day",
    weekdays: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    goal: (kg: string, date: string) => `${kg} kg by ${date}`, next: (date: string) => `Next check-in on ${date}.`,
    setup: "Choose a weight, a date and a day to review your targets each week.",
    evidence: "Keep logging complete food days and weigh-ins. The model needs a stable, current estimate.",
    target: "The calorie target for this date falls outside the check-in limits. Review your goal weight and date.",
    macros: "Check your macro targets in Bodyshop settings. The check-in needs a carb and fat split.",
    maintenance: "Your goal date has passed. This check-in proposes maintenance. Set a new goal when you’re ready.",
    basis: (kg: string, rate: string, kcal: string) => `At a trend weight of ${kg} kg, your goal calls for ${rate} kg/week. Estimated maintenance is ${kcal} kcal/day.`,
    fast: "This date calls for a fast rate of weight change. A later goal date allows a slower pace.",
    proposed: "Proposed daily targets", calories: "Daily calorie target (kcal)", edit: "Edit calories", accept: "Accept targets",
    fixed: "Protein and fiber stay fixed. Carbs and fat keep their current ratio.",
    invalid: (min: string, max: string) => `Enter ${min} to ${max} kcal, with calories left for carbs and fat.`, refresh: "Refresh check-in",
  },
  de: {
    title: "Wöchentlicher Check-in", set: "Ziel festlegen", editGoal: "Ziel bearbeiten", newGoal: "Neues Ziel festlegen", save: "Ziel speichern",
    kg: "Zielgewicht (kg)", date: "Zieldatum (JJJJ-MM-TT)", weekday: "Wochentag für den Check-in",
    weekdays: ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"],
    goal: (kg: string, date: string) => `${kg} kg bis ${date}`, next: (date: string) => `Nächster Check-in am ${date}.`,
    setup: "Wähle ein Zielgewicht, ein Datum und einen Wochentag für deinen Check-in.",
    evidence: "Erfasse weiter vollständige Ernährungstage und Gewichtsmessungen. Das Modell braucht eine stabile, aktuelle Schätzung.",
    target: "Das Kalorienziel für dieses Datum liegt außerhalb der Check-in-Grenzen. Prüfe Zielgewicht und Zieldatum.",
    macros: "Prüfe deine Makroziele in den Bodyshop-Einstellungen. Der Check-in braucht ein Verhältnis von Kohlenhydraten zu Fett.",
    maintenance: "Dein Zieldatum ist vorbei. Dieser Check-in schlägt Erhaltungskalorien vor. Du kannst ein neues Ziel festlegen.",
    basis: (kg: string, rate: string, kcal: string) => `Bei einem Trendgewicht von ${kg} kg erfordert dein Ziel ${rate} kg/Woche. Dein geschätzter Erhaltungsbedarf beträgt ${kcal} kcal/Tag.`,
    fast: "Für dieses Datum müsste sich dein Gewicht schnell ändern. Ein späteres Ziel lässt dir mehr Zeit.",
    proposed: "Vorgeschlagene Tagesziele", calories: "Tägliches Kalorienziel (kcal)", edit: "Kalorien bearbeiten", accept: "Ziele übernehmen",
    fixed: "Eiweiß und Ballaststoffe bleiben gleich. Kohlenhydrate und Fett behalten ihr Verhältnis.",
    invalid: (min: string, max: string) => `Gib ${min} bis ${max} kcal ein. Für Kohlenhydrate und Fett müssen Kalorien übrig bleiben.`, refresh: "Check-in aktualisieren",
  },
};

function useCoachingAction() {
  const text = useText(TEXT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(action: BodyshopAction) {
    setBusy(true);
    setError("");
    try {
      const result = await bodyStore.act(action);
      if (!result.ok) setError(result.message || (result.reason === "offline" ? text.needsConnection : text.failed));
      return result.ok;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

type Goal = Exclude<WeeklyCheckIn, { state: "setup" }>["goal"];

function GoalForm({ goal, today, close }: { goal?: Goal; today: string; close: () => void }) {
  const copy = useText(COPY);
  const colors = useColors();
  const [kg, setKg] = useState(goal?.kg.toString() ?? "");
  const [date, setDate] = useState(goal && goal.date > today ? goal.date : "");
  const [weekday, setWeekday] = useState(goal?.weekday ?? new Date(today + "T00:00:00Z").getUTCDay());
  const { busy, error, submit } = useCoachingAction();
  const action = { type: "coaching.goal", goal: { kg: Number(kg.replace(",", ".")), date, weekday } } as const;
  return <Sheet open title={goal ? copy.editGoal : copy.set} onClose={close}>
    <T>{copy.kg}</T>
    <Field accessibilityLabel={copy.kg} inputMode="decimal" value={kg} onChangeText={setKg} />
    <T>{copy.date}</T>
    <Field accessibilityLabel={copy.date} placeholder="2027-03-15" autoCapitalize="none" maxLength={10} value={date} onChangeText={setDate} />
    <T>{copy.weekday}</T>
    <View accessibilityRole="radiogroup" accessibilityLabel={copy.weekday} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {[1, 2, 3, 4, 5, 6, 0].map((day) => <Press key={day} accessibilityRole="radio" accessibilityState={{ checked: weekday === day }}
        onPress={() => setWeekday(day)} style={{ justifyContent: "center", borderRadius: 9, paddingHorizontal: 10,
          backgroundColor: weekday === day ? colors.page.insights : colors.muted }}>
        <T weight="medium" style={{ color: weekday === day ? colors.onPage : colors.foreground }}>{copy.weekdays[day]}</T>
      </Press>)}
    </View>
    {error ? <T accessibilityRole="alert">{error}</T> : null}
    <Button label={copy.save} disabled={busy || date <= today || !bodyshopAction.safeParse(action).success}
      onPress={async () => { if (await submit(action)) close(); }} />
  </Sheet>;
}

function Proposal({ checkIn, expired }: { checkIn: Extract<WeeklyCheckIn, { state: "proposal" }>; expired: boolean }) {
  const copy = useText(COPY);
  const text = useText(TEXT);
  const locale = LOCALES[useLanguage()];
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const [edit, setEdit] = useState(false);
  const [value, setValue] = useState(String(checkIn.targets.kcal));
  const { busy, error, submit } = useCoachingAction();
  const targets = coachingTargets(checkIn.current, Number(value), checkIn.range);
  return <>
    {!expired ? <T>{copy.basis(number.format(checkIn.trend), new Intl.NumberFormat(locale, { maximumFractionDigits: 2, signDisplay: "exceptZero" }).format(checkIn.weeklyKg), number.format(Math.round(checkIn.maintenance)))}</T> : null}
    {checkIn.fast ? <T weight="semibold">{copy.fast}</T> : null}
    <T weight="semibold">{copy.proposed}</T>
    {edit ? <View style={{ gap: 4 }}>
      <T>{copy.calories}</T>
      <Field accessibilityLabel={copy.calories} inputMode="numeric" value={value} onChangeText={setValue} />
    </View> : null}
    {targets ? <View style={{ gap: 4 }}>
      {(["kcal", "protein", "carbs", "fat", "fiber"] as const).map((key) => <View key={key} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <T>{text.nutrients[key]}</T><T weight="medium">{checkIn.current[key] !== targets[key] ? number.format(checkIn.current[key]) + " → " : ""}{number.format(targets[key])} {key === "kcal" ? "kcal" : "g"}</T>
      </View>)}
    </View> : <T accessibilityRole="alert">{copy.invalid(number.format(checkIn.range.min), number.format(checkIn.range.max))}</T>}
    <T muted>{copy.fixed}</T>
    {error ? <><T accessibilityRole="alert">{error}</T><Button label={copy.refresh} tone="outline" onPress={() => void bodyStore.refresh()} /></> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Button label={copy.accept} disabled={!targets || busy} onPress={() => void submit({ type: "coaching.accept", proposalId: checkIn.id, kcal: Number(value) })} />
      {edit ? null : <Button label={copy.edit} tone="outline" disabled={busy} onPress={() => setEdit(true)} />}
    </View>
  </>;
}

export function CoachingCard({ checkIn, today }: { checkIn: WeeklyCheckIn; today: string }) {
  const copy = useText(COPY);
  const locale = LOCALES[useLanguage()];
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const goal = checkIn.state === "setup" ? undefined : checkIn.goal;
  const expired = goal !== undefined && goal.date < today;
  const formatDate = (day: string) => new Date(day + "T00:00:00Z").toLocaleDateString(locale, { dateStyle: "medium", timeZone: "UTC" });
  return <View style={{ gap: 10, padding: 16, borderWidth: 1, borderRadius: 16, borderColor: colors.border, backgroundColor: colors.card }}>
    <T accessibilityRole="header" weight="semibold" style={{ fontSize: 19 }}>{copy.title}</T>
    {goal ? <T>{copy.goal(goal.kg.toLocaleString(locale), formatDate(goal.date))} · {copy.weekdays[goal.weekday]}</T> : <T muted>{copy.setup}</T>}
    {expired && checkIn.state === "proposal" ? <T>{copy.maintenance}</T> : null}
    {checkIn.state === "scheduled" ? <T muted>{copy.next(formatDate(checkIn.next))}</T> : null}
    {checkIn.state === "blocked" ? <T>{copy[checkIn.reason]}</T> : null}
    {checkIn.state === "proposal" ? <Proposal key={checkIn.id} checkIn={checkIn} expired={expired} /> : null}
    <Button tone="outline" label={expired ? copy.newGoal : goal ? copy.editGoal : copy.set} onPress={() => setOpen(true)} />
    {open ? <GoalForm goal={goal} today={today} close={() => setOpen(false)} /> : null}
  </View>;
}
