import { randomUUID } from "expo-crypto";
import { loggingDay, addDays, type BodyshopAppSnapshot, daysBetween, type WeightReading } from "@tools-platform/service/bodyshop-contract";
import { useRef, useState } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import Svg, { Circle, Line, Polygon, Polyline } from "react-native-svg";
import { bodyStore } from "../../body/store";
import { isMeasurement, newestFirst, parseWeight, readingKg, rollingWeightAverages, weightSummary } from "../../body/weight";
import { SectionTitle, Button, dayParts, Field, type Notice, Press, Screen, Sheet, Snackbar, StepNav, T, usePageColor } from "../kit";
import { type KitchenLanguage, useLanguage, useText } from "../language";
import { useContentLayout } from "../responsive";
import { SwipeStepArea } from "../swipe-step-area";
import { tint, useColors } from "../theme";
import { TEXT } from "./text";

const RANGES = [7, 30, 90] as const;
const kg = (value: number, language: KitchenLanguage) => value.toFixed(1).replace(".", language === "de" ? "," : ".");

function readingTime(reading: WeightReading, language: KitchenLanguage) {
  const stamp = reading.external?.measuredAt ?? reading.loggedAt;
  if (!stamp || !Number.isFinite(Date.parse(stamp))) return reading.time ?? "";
  return new Date(stamp).toLocaleTimeString(language === "de" ? "de-AT" : "en-US", { hour: "2-digit", minute: "2-digit" });
}

export function WeightPage({ snapshot }: { snapshot: BodyshopAppSnapshot }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const wide = useContentLayout().panes > 1;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [open, setOpen] = useState<WeightReading>();
  const { days } = weightSummary(snapshot.history);
  const readings = newestFirst(snapshot.history ?? []);
  const today = readings.filter((one) => one.day === snapshot.today && isMeasurement(one));
  const current = today[0];
  const average = days.find((one) => one.day === snapshot.today);
  const dayName = (day: string) => day === snapshot.today ? text.today : `${dayParts(day, language).weekday} ${dayParts(day, language).dayMonth}`;
  const log = <LogWeight today={snapshot.today} hour={snapshot.dayStartHour} current={current?.kg} count={today.length} average={average?.kg} notify={setNotice} />;
  const list = readings.length ? (
    <View style={{ gap: 4 }}>
      <SectionTitle label={text.weighIns} />
      {readings.map((one) => (
        <Press key={one.id} accessibilityRole="button" onPress={() => setOpen(one)}
          style={({ pressed }) => [styles.row, { borderBottomColor: colors.border, backgroundColor: pressed ? colors.muted : "transparent" }]}>
          <View style={{ flex: 1 }}>
            <T>{[dayName(one.day), readingTime(one, language)].filter(Boolean).join(", ")}</T>
            {one.external ? <T muted style={{ fontSize: 13 }}>{one.external.provider === "healthkit" ? "Apple Health" : "Health Connect"} · {one.external.sourceApp}</T> : null}
          </View>
          <T weight="medium" muted={one.source === "Estimated"}>{readingKg(one.kg, language)} kg</T>
        </Press>
      ))}
    </View>
  ) : null;

  return (
    <Screen fullWidth={wide} title={text.weight} floating={<Snackbar notice={notice} onUndo={() => undefined} onDone={() => setNotice(null)} />}>
      <View style={{ flexDirection: wide ? "row" : "column", gap: wide ? 32 : 16, alignItems: "flex-start" }}>
        <View style={[styles.column, wide && readings.length ? { flex: 1 } : { width: "100%" }]}>{log}
          {days.length > 0 && <WeightTrend days={days} today={snapshot.today} />}
        </View>
        {list && <View style={[styles.column, wide ? { flex: 1 } : { width: "100%" }]}>{list}</View>}
      </View>
      {open ? <ReadingSheet reading={open} title={`${readingKg(open.kg, language)} kg`} day={dayName(open.day)} onClose={() => setOpen(undefined)} notify={setNotice} /> : null}
    </Screen>
  );
}

function LogWeight({ today, hour, current, count, average, notify }: { today: string; hour?: number; current?: number; count: number; average?: number; notify: (notice: Notice) => void }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const { ink } = usePageColor();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [send] = useState(() => bodyStore.actionSender(randomUUID));
  const [duplicate, setDuplicate] = useState<string>();
  const parsed = parseWeight(value);
  const repeat = duplicate === today + "/" + parsed;
  const de = language === "de";
  const invalid = value.trim() !== "" && parsed === undefined;

  async function save() {
    if (parsed === undefined || submitting.current) return;
    if (loggingDay(new Date(), hour) !== today) {
      setError(de ? "Der Tag hat gewechselt. Bitte nach dem Aktualisieren erneut speichern." : "The day changed. Save again after refreshing.");
      void bodyStore.refresh();
      return;
    }
    submitting.current = true;
    setSaving(true);
    Keyboard.dismiss();
    const result = await send({ type: "weight.log", day: today, kg: parsed, repeat });
    submitting.current = false;
    setSaving(false);
    if (result.ok && result.repeated) {
      setDuplicate(today + "/" + parsed);
      setError(undefined);
      return;
    }
    if (result.ok) { setDuplicate(undefined); setValue(""); setError(undefined); notify({ message: text.weightSaved(readingKg(parsed, language)) }); return; }
    setError(result.reason === "refused" ? result.message : result.reason === "offline" ? text.needsConnection : text.failed);
  }

  return (
    <View style={[styles.card, { backgroundColor: colors.muted, borderColor: "transparent" }]}>
      <View style={{ gap: 4 }} accessibilityLiveRegion="polite">
        <SectionTitle label={current === undefined ? text.todayWeight : text.latestWeight} />
        {current !== undefined && <T weight="semibold" style={{ fontSize: 32, color: ink }}>{readingKg(current, language)} kg</T>}
        {count > 1 && average !== undefined ? <T muted>{text.weightAverage(kg(average, language), count)}</T> : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexGrow: 1, flexBasis: 132 }}>
          <Field accessibilityLabel={text.weight} value={value} editable={!saving} inputMode="decimal" returnKeyType="done"
            onChangeText={(next) => { setValue(next); setDuplicate(undefined); setError(undefined); }} onSubmitEditing={() => void save()}
            placeholder={text.weightPlaceholder} style={{ flex: 1 }} />
          <T muted>kg</T>
        </View>
        <Button label={saving ? text.savingWeight : repeat ? de ? "Erneut eintragen" : "Log again" : text.saveWeight} disabled={saving || parsed === undefined} onPress={() => void save()} />
      </View>
      {repeat && <T accessibilityLiveRegion="polite">{de ? "In den letzten 10 Minuten schon erfasst. Keine neue Messung gespeichert." : "Already logged in the last 10 minutes. No new reading was saved."}</T>}
      {invalid ? <T muted>{text.weightRange}</T> : null}
      {error ? <T accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</T> : null}
    </View>
  );
}

export function WeightTrend({ days, today, period }: { days: readonly { day: string; kg: number }[]; today: string; period?: 7 | 30 | 90 }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const { ink, hue } = usePageColor();
  const [localRange, setRange] = useState<(typeof RANGES)[number]>(30);
  const range = period ?? localRange;
  const [showAverage, setShowAverage] = useState(true);
  const [selectedDay, setSelectedDay] = useState<string>();
  const [width, setWidth] = useState(0);
  const height = 148;
  const pad = 8;
  const from = addDays(today, 1 - range);
  const visible = days.filter(({ day }) => day >= from && day <= today);
  const found = visible.findIndex(({ day }) => day === selectedDay);
  const index = found < 0 ? visible.length - 1 : found;
  const selected = visible[index];
  const first = visible[0];
  const latest = visible.at(-1);
  const change = first && latest && first !== latest ? latest.kg - first.kg : undefined;
  const average = rollingWeightAverages(days).filter(({ day }) => day >= from && day <= today);
  const values = [...visible, ...(showAverage && visible.length > 1 ? average : [])].map(({ kg }) => kg);
  const dailyValues = visible.map(({ kg }) => kg);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const increment = Math.max(0.5, Math.ceil((high - low) * 0.5 + 0.1));
  const middle = (low + high) / 2;
  const levels = [middle + increment, middle, middle - increment];
  const plotWidth = Math.max(1, width - 2 * pad);
  const point = (one: { day: string; kg: number }) => ({
    x: pad + daysBetween(from, one.day) / (range - 1) * plotWidth,
    y: pad + (levels[0]! - one.kg) / (2 * increment) * (height - 2 * pad),
  });
  const points = visible.map(point);
  const active = points[index];
  const selectedAverage = average.find(({ day }) => day === selected?.day);
  const moveSelection = (step: -1 | 1) => {
    const next = visible[index + step];
    if (!next) return false;
    setSelectedDay(next.day);
    return true;
  };
  const line = points.map(({ x, y }) => `${x},${y}`).join(" ");

  const averageLine = average.map(point).map(({ x, y }) => `${x},${y}`).join(" ");

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <SectionTitle label={text.weightTrend} />
      {period === undefined ? <View accessibilityRole="radiogroup" style={[styles.ranges, { backgroundColor: colors.muted }]}>
        {RANGES.map((days) => (
          <Press key={days} accessibilityRole="radio" accessibilityState={{ selected: range === days }}
            onPress={() => { setRange(days); setSelectedDay(undefined); }}
            style={[styles.range, range === days && { backgroundColor: hue }]}>
            <T weight="medium" style={{ color: range === days ? colors.onPage : colors.foreground }}>{text.trendDays(days)}</T>
          </Press>
        ))}
      </View> : null}
      {selected ? <>
        <View style={styles.trendHeader}>
          <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
            <T weight="semibold" style={{ fontSize: 32 }}>{kg(selected.kg, language)} kg</T>
            <T muted>{text.dailyWeight(dayParts(selected.day, language).dayMonth)}</T>
          </View>
          <StepNav labels={[text.previousReading, text.nextReading]} canGoBack={!!visible[index - 1]} canGoForward={!!visible[index + 1]} onStep={moveSelection} />
        </View>
        {visible.length > 1 ? <Press accessibilityRole="checkbox" accessibilityState={{ checked: showAverage }}
          onPress={() => setShowAverage(!showAverage)} style={styles.averageToggle}>
          <T weight="medium" style={{ color: showAverage ? colors.pageInk.kitchen : colors.mutedForeground }}>{showAverage ? "✓  " : "+  "}{text.rollingAverage}{showAverage && selectedAverage ? ` · ${kg(selectedAverage.kg, language)} kg` : ""}</T>
        </Press> : null}
        <SwipeStepArea onStep={moveSelection}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ justifyContent: "space-between", alignItems: "flex-end" }} importantForAccessibility="no-hide-descendants">
              {levels.map((level) => <T key={level} muted style={styles.axis}>{kg(level, language)}</T>)}
            </View>
            <Press style={{ flex: 1, height }} accessibilityRole="adjustable" accessibilityLabel={text.weightTrend}
              accessibilityValue={{ text: `${dayParts(selected.day, language).dayMonth}, ${kg(selected.kg, language)} kg` }}
              accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
              onAccessibilityAction={(event) => moveSelection(event.nativeEvent.actionName === "increment" ? 1 : -1)}
              onLayout={(event) => setWidth(event.nativeEvent.layout.width)} onPress={(event) => {
                const x = event.nativeEvent.locationX;
                const nearest = points.reduce((best, point, next) => Math.abs(point.x - x) < Math.abs(points[best]!.x - x) ? next : best, 0);
                setSelectedDay(visible[nearest]?.day);
              }}>
              <View pointerEvents="none">
                {width > 0 && active ? <Svg width={width} height={height}>
                  {[pad, height / 2, height - pad].map((y) => <Line key={y} x1={pad} x2={width - pad} y1={y} y2={y} stroke={colors.border} />)}
                  {points.length > 1 ? <>
                    <Polygon points={`${points[0]!.x},${height - pad} ${line} ${points.at(-1)!.x},${height - pad}`} fill={tint(ink, 12, colors.card)} />
                    <Polyline points={line} fill="none" stroke={ink} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
                  </> : null}
                  {showAverage && points.length > 1 ? <Polyline points={averageLine} fill="none" stroke={colors.pageInk.kitchen} strokeWidth={2.5} strokeDasharray="5 4" strokeLinecap="round" /> : null}
                  <Line x1={active.x} x2={active.x} y1={pad} y2={height - pad} stroke={ink} strokeDasharray="3 4" />
                  <Circle cx={active.x} cy={active.y} r={5} fill={ink} stroke={colors.card} strokeWidth={2} />
                </Svg> : null}
              </View>
            </Press>
          </View>
        </SwipeStepArea>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <T muted style={styles.axis}>{dayParts(from, language).dayMonth}</T>
          <T muted style={styles.axis}>{dayParts(today, language).dayMonth}</T>
        </View>
        {change !== undefined && first && latest ? <T muted style={{ fontSize: 13 }}>
          {text.trendChange(`${change > 0 ? "+" : change < 0 ? "−" : ""}${kg(Math.abs(change), language)}`, dayParts(first.day, language).dayMonth, dayParts(latest.day, language).dayMonth)}
        </T> : null}
        <View style={[styles.weightStats, { borderTopColor: colors.border }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <T muted style={styles.axis}>{text.lowestWeight}</T>
            <T weight="semibold">{kg(Math.min(...dailyValues), language)} kg</T>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <T muted style={styles.axis}>{text.highestWeight}</T>
            <T weight="semibold">{kg(Math.max(...dailyValues), language)} kg</T>
          </View>
        </View>
        <T muted style={styles.axis}>{text.weighInDays(visible.length, range)}</T>
      </> : <T muted>{text.noWeightsInRange}</T>}
    </View>
  );
}

function ReadingSheet({ reading, title, day, onClose, notify }: { reading: WeightReading; title: string; day: string; onClose: () => void; notify: (notice: Notice) => void }) {
  const text = useText(TEXT);
  const colors = useColors();
  const [error, setError] = useState<string>();

  const language = useLanguage();
  const de = language === "de";
  const [value, setValue] = useState(String(reading.kg).replace(".", de ? "," : "."));
  const [busy, setBusy] = useState(false);
  const kg = parseWeight(value);
  const editable = !reading.external && isMeasurement(reading);
  async function save(correct: boolean) {
    if (busy || (correct && !kg)) return;
    setBusy(true);
    const result = await bodyStore.act(correct
      ? { type: "weight.correct", id: reading.id, original: reading.kg, kg: kg! }
      : { type: "remove", kind: "weight", id: reading.id });
    setBusy(false);
    if (result.ok) { notify({ message: correct ? text.weightSaved(readingKg(kg!, language)) : text.weightRemoved }); onClose(); return; }
    setError(result.reason === "refused" ? result.message : result.reason === "offline" ? text.needsConnection : text.failed);
  }

  return (
    <Sheet open onClose={onClose} title={title} description={[day, readingTime(reading, language)].filter(Boolean).join(", ")}
      footer={<View style={{ width: "100%", flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <Button tone="destructive" label={text.remove} disabled={busy} onPress={() => void save(false)} />
        {editable && <Button label={text.saveWeight} disabled={busy || !kg || kg === reading.kg} onPress={() => void save(true)} />}
      </View>}>
      {editable && <>
        <T weight="medium">{de ? "Messung korrigieren (kg)" : "Correct reading (kg)"}</T>
        <Field accessibilityLabel={text.weight} value={value} inputMode="decimal" selectTextOnFocus editable={!busy} onChangeText={setValue} />
        {!kg && <T muted>{text.weightRange}</T>}
      </>}
      {reading.external && <T muted>{de ? "Ändere die Messung in der Quell-App." : "Edit this reading in its source app."} · {reading.external.sourceApp}</T>}
      {reading.notes ? <T muted>{reading.notes}</T> : null}
      {error ? <T accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</T> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12, padding: 16, borderRadius: 16, borderWidth: 1 },
  ranges: { flexDirection: "row", borderRadius: 12, padding: 4, gap: 4 },
  range: { flex: 1, minHeight: 48, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  trendHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  averageToggle: { alignSelf: "flex-start", minHeight: 48, justifyContent: "center" },
  weightStats: { flexDirection: "row", gap: 12, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  axis: { fontSize: 12, fontVariant: ["tabular-nums"] },
  column: { gap: 16, maxWidth: 720 },
  row: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 4, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
});
