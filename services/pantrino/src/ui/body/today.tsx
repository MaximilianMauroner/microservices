import { addDays, type BodyshopAppSnapshot, nutrientTotal, MEALS } from "@tools-platform/service/bodyshop-contract";
import { formatNumber } from "@tools-platform/service/kitchen-contract";
import { router } from "expo-router";
import { ChevronRight, Footprints, Moon, Plus, Scale } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { isMeasurement, newestFirst, readingKg } from "../../body/weight";
import { bodyStore, useBody } from "../../body/store";
import { SectionTitle, Button, dayParts, Empty, FloatingButton, type Notice, Press, Screen, Sheet, Snackbar, StepNav, T } from "../kit";
import { SwipeStepArea } from "../swipe-step-area";
import { useContentLayout } from "../responsive";
import { useLanguage, useText } from "../language";
import { tint, useColors } from "../theme";
import { FoodCharts } from "./food-charts";
import { LogSheet, unitLabel } from "./log-sheet";
import { TEXT } from "./text";

type Entry = BodyshopAppSnapshot["entries"][number];

/** One Bodyshop day: what is eaten against the targets, and the food by meal. */
export function Today({ snapshot }: { snapshot: BodyshopAppSnapshot }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const wide = useContentLayout().panes > 1;
  const [logging, setLogging] = useState(false);
  const [entry, setEntry] = useState<Entry>();
  const [notice, setNotice] = useState<Notice | null>(null);
  const { day, today, targets, entries, checkIn } = snapshot;
  const energy = nutrientTotal(entries, "kcal");
  const kcal = energy === null ? null : Math.round(energy);
  const title = day === today ? text.today : day === addDays(today, -1) ? text.yesterday : `${dayParts(day, language).weekdayLong} ${dayParts(day, language).dayMonth}`;
  const { status, savedAwaitingRefresh } = useBody();
  const stale = useText({
    en: { saved: "Saved. Refresh to see the latest diary.", message: "This view may be out of date. Refresh before logging again.", retry: "Refresh" },
    de: { saved: "Gespeichert. Aktualisiere das Tagebuch für den neuesten Stand.", message: "Die Ansicht ist möglicherweise veraltet. Vor dem nächsten Eintrag aktualisieren.", retry: "Aktualisieren" },
  });
  const go = (step: -1 | 1) => void bodyStore.refresh(addDays(day, step), "day");

  return (
    <Screen fullWidth={wide} title={title} facts={text.ofTarget(kcal ?? "?", targets.kcal)}
      floating={<Snackbar notice={notice} onUndo={() => undefined} onDone={() => setNotice(null)} />}
      fab={<FloatingButton icon={Plus} label={text.logFood} onPress={() => setLogging(true)} />}
      actions={<>
        {day === today ? null : <Button tone="outline" label={text.today} onPress={() => void bodyStore.refresh(today, "day")} />}
        <StepNav labels={[text.previousDay, text.nextDay]} canGoForward={day < today} onStep={go} />
      </>}>
      {status === "failed" || status === "offline" ? <View accessibilityLiveRegion="polite">
        <T accessibilityRole="alert" style={{ color: colors.destructive }}>{savedAwaitingRefresh ? stale.saved : stale.message}</T><Button label={stale.retry} tone="outline" onPress={() => void bodyStore.refresh(day)} />
      </View> : null}
      <View style={{ flexDirection: wide ? "row" : "column", gap: wide ? 32 : 16, alignItems: "flex-start" }}>
        <View style={[styles.column, wide ? { flex: 1 } : { width: "100%" }]}>
          <SwipeStepArea onStep={(step) => {
            if ((step > 0 && day >= today) || bodyStore.getState().status === "loading") return false;
            go(step);
            return true;
          }}>
            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <T weight="semibold" style={{ fontSize: 28, color: kcal !== null && kcal > targets.kcal ? colors.destructive : colors.foreground }}>
                {kcal === null ? "?" : kcal > targets.kcal ? text.over(kcal - targets.kcal) : text.left(targets.kcal - kcal)}
              </T>
              {kcal !== null ? <NutrientBar share={kcal / targets.kcal} color={colors.nutrient.kcal} /> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
                {(["protein", "carbs", "fat", "fiber"] as const).map((key) => {
                  const value = nutrientTotal(entries, key);
                  return <View key={key} style={{ flexGrow: 1, flexBasis: "40%", gap: 4 }}>
                    <T muted style={{ fontSize: 12 }}>{text.nutrients[key]}</T>
                    <T weight="medium">{value === null ? "?" : formatNumber(Math.round(value), language)} / {targets[key]} g</T>
                    {value !== null ? <NutrientBar share={value / targets[key]} color={colors.nutrient[key]} /> : null}
                  </View>;
                })}
              </View>
              {entries.some((one) => one.check !== "Ready") ? <T muted style={{ fontSize: 12 }}>{text.checks}</T> : null}
            </View>
          </SwipeStepArea>
          <DayCheckIn checkIn={checkIn} weights={snapshot.weights} />
        </View>
        <View style={[styles.column, wide ? { flex: 1 } : { width: "100%" }]}>
          {entries.length ? <FoodCharts entries={entries} /> : null}
          {entries.length ? MEALS.filter((meal) => entries.some((one) => one.meal === meal)).map((meal) => {
            const rows = entries.filter((one) => one.meal === meal);
            const mealKcal = nutrientTotal(rows, "kcal");
            return (
              <View key={meal} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <SectionTitle label={text.meals[meal]} />
                  <T muted>{mealKcal === null ? "?" : formatNumber(Math.round(mealKcal), language)} {text.kcal}</T>
                </View>
                {rows.map((one) => (
                  <Press key={one.id} accessibilityRole="button" onPress={() => setEntry(one)}
                    style={({ pressed }) => [styles.entry, { borderBottomColor: colors.border, backgroundColor: pressed ? colors.muted : "transparent" }]}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <T>{one.food}</T>
                      <T muted style={{ fontSize: 12 }}>{one.amount === null ? "" : `${formatNumber(one.amount, language)} ${unitLabel(one.unit, language, one.amount)}`}</T>
                    </View>
                    <T weight="medium">{one.nutrients.kcal === null ? "?" : formatNumber(Math.round(one.nutrients.kcal), language)}</T>
                  </Press>
                ))}
              </View>
            );
          }) : <Empty title={text.nothingLogged} />}
        </View>
      </View>
      {logging ? <LogSheet day={day} onClose={() => setLogging(false)} notify={setNotice} /> : null}
      {entry ? <EntrySheet entry={entry} onClose={() => setEntry(undefined)} notify={setNotice} /> : null}
    </Screen>
  );
}

function DayCheckIn({ checkIn, weights }: Pick<BodyshopAppSnapshot, "checkIn" | "weights">) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const weight = newestFirst(weights).find(isMeasurement)?.kg;
  const metric = (value: number | null | undefined) => value == null ? "—" : formatNumber(Math.round(value * 10) / 10, language);
  const metrics = [
    { label: text.stepMetric, icon: Footprints, value: metric(checkIn?.steps), color: colors.positive },
    { label: text.sleepMetric, icon: Moon, value: checkIn?.sleep == null ? "—" : `${metric(checkIn.sleep)} h`, color: colors.pageInk.kitchen },
    { label: text.weightMetric, icon: Scale, value: weight == null ? "—" : `${readingKg(weight, language)} kg`, color: colors.pageInk.weight },
  ];

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <SectionTitle label={text.checkIn} />
      <View style={styles.metrics}>
        {metrics.map(({ label, icon: Icon, value, color }) => (
          <View key={label} style={[styles.metric, { backgroundColor: colors.muted }]}>
            <Icon size={17} color={color} />
            <T muted style={{ fontSize: 12 }}>{label}</T>
            <T weight="semibold" style={{ fontSize: 16, fontVariant: ["tabular-nums"] }}>
              {value}
            </T>
          </View>
        ))}
      </View>
      <Press accessibilityRole="button" onPress={() => router.navigate("/(tabs)/weight")} style={styles.trendLink}>
        <T weight="medium" style={{ color: colors.pageInk.weight, flex: 1 }}>{text.openWeightTrend}</T>
        <ChevronRight size={18} color={colors.pageInk.weight} />
      </Press>
    </View>
  );
}

export function NutrientBar({ share, color }: { share: number; color: string }) {
  const colors = useColors();
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: tint(color, 18, colors.background), overflow: "hidden" }}>
      <View style={{ width: `${Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0)) * 100}%`, height: "100%", borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

/** One logged food, with its values. A correction of amounts stays on the web; the phone can remove an entry. */
function EntrySheet({ entry, onClose, notify }: { entry: Entry; onClose: () => void; notify: (notice: Notice) => void }) {
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const [error, setError] = useState<string>();

  async function remove() {
    const result = await bodyStore.act({ type: "remove", kind: "entry", id: entry.id });
    if (result.ok) { notify({ message: text.removed(entry.food) }); onClose(); return; }
    setError(result.reason === "refused" ? result.message : result.reason === "offline" ? text.needsConnection : text.failed);
  }

  return (
    <Sheet open onClose={onClose} title={entry.food} description={`${text.meals[entry.meal]}${entry.amount === null ? "" : `, ${formatNumber(entry.amount, language)} ${unitLabel(entry.unit, language, entry.amount)}`}`}
      footer={<View style={{ width: "100%", flexDirection: "row", justifyContent: "flex-end" }}><Button tone="destructive" label={text.remove} onPress={() => void remove()} /></View>}>
      <View style={{ flexDirection: "row", gap: 4 }}>
        {(["kcal", "protein", "carbs", "fat", "fiber"] as const).map((key) => (
          <View key={key} style={{ flex: 1, alignItems: "center", gap: 2 }}>
            <T muted style={{ fontSize: 11, textAlign: "center" }}>{text.nutrients[key]}</T>
            <T weight="semibold" style={{ color: colors.nutrient[key] }}>{entry.nutrients[key] === null ? "?" : formatNumber(key === "kcal" ? Math.round(entry.nutrients[key]!) : Math.round(entry.nutrients[key]! * 10) / 10, language)}</T>
          </View>
        ))}
      </View>
      {entry.notes ? <T muted>{entry.notes}</T> : null}
      {error ? <T accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</T> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12, padding: 16, borderRadius: 16, borderWidth: 1 },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  metric: { flexGrow: 1, flexBasis: "29%", minWidth: 80, borderRadius: 12, padding: 10, gap: 4 },
  trendLink: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: -8 },
  column: { gap: 16, maxWidth: 720 },
  entry: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 4, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
});
