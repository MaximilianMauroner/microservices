import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { readWorkouts } from "../../health/workouts";
import type { DeviceWorkout } from "../../health/workout-history";
import { Button, T } from "../kit";
import { LOCALES, useLanguage, useText } from "../language";
import { useColors } from "../theme";

const copy = {
  en: { title: "Workouts from this phone", read: "Read workouts", refresh: "Refresh workouts", loading: "Reading workouts…",
    detail: "Read the past 30 days. These sessions stay on this phone.", empty: "No workouts are visible. Check which apps can share workouts in your health settings.",
    permission: "Allow workout access in your health settings.", failed: "Could not read workouts. Try again.", unavailable: "The health service is unavailable on this device.",
    more: "Show more", fallback: "Workout" },
  de: { title: "Trainings auf diesem Gerät", read: "Trainings einlesen", refresh: "Trainings aktualisieren", loading: "Trainings werden gelesen…",
    detail: "Lies die letzten 30 Tage ein. Die Trainings bleiben auf diesem Gerät.", empty: "Keine Trainings sichtbar. Prüfe in den Gesundheitseinstellungen, welche Apps Trainings teilen dürfen.",
    permission: "Erlaube den Zugriff auf Trainings in den Gesundheitseinstellungen.", failed: "Trainings konnten nicht gelesen werden. Versuche es erneut.", unavailable: "Der Gesundheitsdienst ist auf diesem Gerät nicht verfügbar.",
    more: "Mehr anzeigen", fallback: "Training" },
};

export function DeviceWorkouts() {
  const text = useText(copy), language = useLanguage(), colors = useColors();
  const focused = useIsFocused();
  const generation = useRef(0);
  const [result, setResult] = useState<DeviceWorkout[] | "loading" | "permission" | "unavailable" | "failed" | null>(null);
  const [limit, setLimit] = useState(5);
  useEffect(() => {
    const clear = () => { generation.current++; setResult(null); setLimit(5); };
    if (!focused) clear();
    const sub = AppState.addEventListener("change", state => {
      if (state === "background") setResult(previous => previous === "loading" ? previous : null);
    });
    return () => { generation.current++; sub.remove(); };
  }, [focused]);
  if (!focused || (Platform.OS !== "ios" && Platform.OS !== "android")) return null;

  async function load() {
    const read = ++generation.current, now = new Date();
    setResult("loading");
    try {
      const rows = await readWorkouts(new Date(now.getTime() - 30 * 86400000), now);
      if (read === generation.current) { setLimit(5); setResult(AppState.currentState === "background" ? null : rows); }
    } catch (error) {
      if (read === generation.current) setResult(error instanceof Error && (error.message === "permission" || error.message === "unavailable") ? error.message : "failed");
    }
  }

  return <View style={{ padding: 16, gap: 8, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
    <T weight="semibold" accessibilityRole="header">{text.title}</T>
    <T muted>{Platform.OS === "ios" ? "Apple Health" : "Health Connect"} · {text.detail}</T>
    <Button label={Array.isArray(result) ? text.refresh : text.read} tone="outline" disabled={result === "loading"} onPress={() => void load()} />
    {typeof result === "string" ? <T muted accessibilityLiveRegion="polite">{text[result]}</T> : null}
    {Array.isArray(result) && !result.length ? <T muted>{text.empty}</T> : null}
    {Array.isArray(result) && result.slice(0, limit).map(row => <View key={row.id} style={{ gap: 2, paddingVertical: 6 }}>
      <T weight="medium">{row.name || text.fallback} · {Math.max(1, Math.round(row.minutes))} min</T>
      <T muted>{new Date(row.start).toLocaleString(LOCALES[language], { dateStyle: "medium", timeStyle: "short" })}{row.source ? " · " + row.source : ""}</T>
    </View>)}
    {Array.isArray(result) && result.length > limit ? <Button label={text.more} tone="outline" onPress={() => setLimit(limit + 10)} /> : null}
  </View>;
}
