import { readTraining } from "../train/journal";
import { vault, localVault } from "../../storage/vault";
import { router } from "expo-router";
import { Activity, ChevronRight, Info, LogIn, LogOut, MessageSquareWarning, type LucideIcon, RefreshCw, Users } from "lucide-react-native";
import { type ReactNode, useContext, useState } from "react";
import { ActivityIndicator, Alert, Platform, StyleSheet, View } from "react-native";
import { useRecipeDrafts, useApp, useBodyshop, useKitchen, useSync } from "../../state";
import { privateEstimate } from "../../body/model";
import { LogSheet } from "../body/log-sheet";
import { formatNumber } from "@tools-platform/service/kitchen-contract";
import type { RefusedPortion, SyncStatus } from "../../sync/model";
import { SectionTitle, Button, Field, useKitText, HueBadge, Press, Screen, Sheet, T, usePageColor } from "../kit";
import { KITCHEN_LANGUAGES, type KitchenLanguage, LANGUAGE_NAMES, LanguageContext, LOCALES, useText } from "../language";
import { haptic, useHaptics, VIBRATION } from "../haptics";
import { tint, useColors } from "../theme";
import { useLocalText } from "../local-mode";
import { ReportSheet } from "../report-sheet";
import { TEXT } from "./text";
import { HEALTH_METRICS_TEXT } from "../body/health-metrics-text";
import { HealthSettings } from "../body/health-settings";

/** The Kitchen tab: the open kitchen, its ingredients and members, sync, language, and sign-out. It works before the first kitchen arrives. */
export function KitchenHub() {
  const open = useKitchen();
  const { signOut, openKitchen, openLocal, showSignIn, session, hasLocal } = useApp();
  const [estimate, setEstimate] = useState<{ portion: RefusedPortion; clientActionId: string }>();
  const { status, pending, notices, sync, dismiss, view } = useSync();
  const { language, setLanguage } = useContext(LanguageContext);
  const { vibration, setVibration } = useHaptics();
  const bodyshop = useBodyshop();
  const text = useText(TEXT);
  const kitText = useKitText();
  const metricsText = useText(HEALTH_METRICS_TEXT);
  const localText = useLocalText();
  const sections = useText({
    en: { services: "Services", preferences: "Preferences", account: "Account and support" },
    de: { services: "Dienste", preferences: "Einstellungen", account: "Konto und Hilfe" },
  });
  const colors = useColors();
  const [switching, setSwitching] = useState(false);
  const [reporting, setReporting] = useState(false);
  const kitchen = open?.kitchen;
  const state = status.kind === "local" ? status.persistence === "failed" ? localText.failed : status.persistence === "saving" ? localText.saving : localText.title : syncLine(status, language);
  const drafts = useRecipeDrafts();
  async function confirmSignOut() {
    const training = await readTraining(false, { account: vault, local: localVault }).catch(() => null);
    const de = language === "de";
    const count = training?.saved.history.length ?? 0;
    const draft = Number(!!training?.saved.draft);
    const warning = !training || training.damaged
      ? de ? "Trainingsdaten konnten nicht geprüft werden. Ungesendete Trainings gehen verloren." : "Workout data could not be checked. Unsent workouts will be lost."
      : count || draft ? de ? `Auch gelöscht: ${count} ungesendete Trainings und ${draft} Entwürfe.` : `Also deleted: ${count} unsent workouts and ${draft} drafts.` : "";
    const recipes = drafts.size ? (de ? `Ungespeicherte Rezeptentwürfe gehen verloren (${drafts.size}).` : `Unsaved recipe drafts will be lost (${drafts.size}).`) : "";
    Alert.alert(text.signOutTitle, [pending ? text.signOutLoses(pending) : text.signOutBody, warning, recipes].filter(Boolean).join("\n\n"), [
      { text: text.cancel, style: "cancel" },
      ...(warning && bodyshop.access === "shown" ? [{ text: de ? "Training öffnen" : "Review workouts", onPress: () => router.navigate("/train") }] : []),
      { text: text.signOut, style: "destructive", onPress: () => void signOut() }
    ]);
  }

  return (
    <Screen title={kitText.profile} back={{ label: kitText.back, onPress: () => router.back() }}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <HueBadge size={44} />
        <View style={{ flex: 1, gap: 2 }}>
          <T weight="semibold" style={{ fontSize: 18 }}>{open && kitchen ? kitchen.kitchen.name : text.noKitchen}</T>
          <T muted style={styles.small}>{[state, pending ? text.unsent(pending) : ""].filter(Boolean).join(" · ")}</T>
        </View>
        <Press accessibilityRole="button" accessibilityLabel={session === "local" ? localText.title : text.syncNow} accessibilityState={{ busy: status.kind === "syncing" }} onPress={() => session === "local" ? Alert.alert(localText.title, localText.limits) : void sync()}
          style={({ pressed }) => [styles.sync, { borderColor: colors.controlBorder, backgroundColor: colors.control, opacity: pressed ? 0.7 : 1 }]}>
          {status.kind === "syncing" ? <ActivityIndicator color={colors.mutedForeground} /> : session === "local" ? <Info size={20} color={colors.foreground} /> : <RefreshCw size={20} color={colors.foreground} />}
        </Press>
      </View>
      {status.kind === "failed" && status.blocked ? <BlockedEdit key={status.blocked.item.clientActionId} {...status.blocked} /> : null}
      {open && open.kitchens.length > 1 ? <Button tone="outline" label={text.switchKitchen} onPress={() => setSwitching(true)} /> : null}
      {kitchen ? <>
        {session === "signed-in" ? <View style={styles.note}>
          <Users size={18} color={colors.mutedForeground} />
          <T muted style={[styles.small, { flex: 1 }]}>{`${kitchen.kitchen.members.map((member) => member.email).join(", ") || text.noMembers}`}</T>
        </View> : null}
      </> : null}
      {estimate && bodyshop.snapshot ? <LogSheet initial={privateEstimate} day={estimate.portion.day} meal={estimate.portion.meal}
        onClose={() => setEstimate(undefined)} notify={({ message }) => { void dismiss(estimate.clientActionId); Alert.alert(message); }} /> : null}
      {notices.map((notice) => {
        const portion = "portion" in notice ? notice.portion : undefined;
        const source = portion && view?.kitchens.find(one => one.kitchen.id === portion.kitchenId);
        const available = source?.leftovers.find(one => one.id === portion?.id)?.servings ?? 0;
        return (
        <View key={notice.clientActionId} style={{ padding: 12, borderRadius: 12, backgroundColor: tint(colors.destructive, 12, colors.card), gap: 8 }}>
          <T weight="semibold" style={{ color: colors.destructive }}>{text.refused}</T>
          <T>{"unsaved" in notice ? text.unsaved : notice.message}</T>
          {portion && bodyshop.snapshot ? <>
            {source ? <T>{language === "de" ? "Verbleibende Portionen" : "Remaining portions"}: {formatNumber(available, language)}</T> : null}
            <Button tone="outline" label={language === "de" ? "Privat schätzen (ohne Vorratsänderung)" : "Log a private estimate (no stock change)"}
              onPress={() => setEstimate({ portion, clientActionId: notice.clientActionId })} />
          </> : null}
          <View style={{ flexDirection: "row" }}><Button tone="outline" compact label={text.dismiss} onPress={() => void dismiss(notice.clientActionId)} /></View>
        </View>
      ); })}
      {(Platform.OS === "android" || Platform.OS === "ios") && session === "signed-in" && bodyshop.access !== "none" ? (
        <View style={styles.section}>
          <SectionTitle label={sections.services} />
          <List>
            <Row icon={Activity} title={metricsText.title} detail={metricsText.manage} onPress={() => router.push("/health-metrics-settings")} />
          </List>
          <HealthSettings />
        </View>
      ) : null}
      <View style={styles.section}>
        <SectionTitle label={sections.preferences} />
        <Choice label={text.language} options={KITCHEN_LANGUAGES} names={LANGUAGE_NAMES} value={language} onValue={setLanguage} />
        <Choice label={text.vibration} options={VIBRATION} names={text.vibrations} value={vibration} silent onValue={(next) => { setVibration(next); haptic("toggle"); }} />
        {bodyshop.access !== "none" ? <Choice label={text.bodyshop} options={BODYSHOP} names={text.bodyshopStates} value={bodyshop.access} onValue={(next) => bodyshop.setShown(next === "shown")} /> : null}
      </View>
      <View style={styles.section}>
        <SectionTitle label={sections.account} />
        {session === "local" ? <T muted style={styles.small}>{localText.separate}</T> : <Button tone="outline" label={hasLocal ? localText.returnLocal : localText.useLocal} onPress={() => Alert.alert(localText.title, `${localText.limits}\n\n${localText.accountWarning}`, [
          { text: text.cancel, style: "cancel" },
          { text: hasLocal ? localText.returnLocal : localText.useLocal, onPress: () => void openLocal().catch(() => undefined) },
        ])} />}
        <List>
          <Row icon={MessageSquareWarning} title={text.report} detail={text.reportDetail} onPress={() => setReporting(true)} />
        </List>
        <List>
          <Press accessibilityRole="button" onPress={session === "local" ? () => void showSignIn().catch(() => undefined) : confirmSignOut} style={({ pressed }) => [styles.row, { justifyContent: "center", opacity: pressed ? 0.7 : 1 }]}>
            {session === "local" ? <LogIn size={18} color={colors.foreground} /> : <LogOut size={18} color={colors.destructive} />}
            <T weight="medium" style={{ color: session === "local" ? colors.foreground : colors.destructive }}>{session === "local" ? localText.signIn : text.signOut}</T>
          </Press>
        </List>
      </View>
      <ReportSheet open={reporting} onClose={() => setReporting(false)} signedIn={session === "signed-in"} page="/settings" />
      <Sheet open={switching} onClose={() => setSwitching(false)} title={text.kitchens}>
        {open?.kitchens.map(({ kitchen: one }) => {
          const active = one.id === kitchen?.kitchen.id;
          return (
            <Press key={one.id} accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => { openKitchen(one.id); setSwitching(false); }}
              style={{ padding: 14, borderRadius: 14, borderWidth: 1, borderColor: active ? colors.foreground : colors.border, backgroundColor: colors.control }}>
              <T weight="semibold">{one.name}</T>
              <T muted style={{ fontSize: 13, marginTop: 2 }}>{one.members.length ? one.members.map((member) => member.email).join(", ") : text.noMembers}</T>
            </Press>
          );
        })}
      </Sheet>
    </Screen>
  );
}

function BlockedEdit({ item, repair }: NonNullable<Extract<SyncStatus, { kind: "failed" }>["blocked"]>) {
  const text = useText({
    en: { title: "This change is too large. Later changes are waiting.", instructions: "Shorten the instructions", retry: "Save and retry", discard: "Discard this change", confirm: "Later changes will sync without this edit." },
    de: { title: "Diese Änderung ist zu groß. Spätere Änderungen warten.", instructions: "Anleitung kürzen", retry: "Speichern und erneut versuchen", discard: "Änderung verwerfen", confirm: "Spätere Änderungen werden ohne diese Änderung synchronisiert." },
  });
  const colors = useColors();
  const { cancel } = useText(TEXT);
  const recipe = item.action.type === "recipe.save" ? item.action : null;
  const [instructions, setInstructions] = useState(recipe?.instructions ?? "");
  return <View style={styles.section}>
    <T accessibilityRole="alert" weight="semibold" style={{ color: colors.destructive }}>{text.title}</T>
    <T>{recipe?.name ?? item.action.type} · {new Date(item.queuedAt).toLocaleString()}</T>
    {recipe ? <>
      <T>{text.instructions}</T>
      <Field multiline accessibilityLabel={text.instructions} value={instructions} onChangeText={setInstructions} />
      <Button label={text.retry} disabled={instructions === recipe.instructions} onPress={() => void repair(instructions)} />
    </> : null}
    <Button tone="destructive" label={text.discard} onPress={() => Alert.alert(text.discard, text.confirm, [
      { text: cancel, style: "cancel" }, { text: text.discard, style: "destructive", onPress: () => void repair(null) },
    ])} />
  </View>;
}



const BODYSHOP = ["hidden", "shown"] as const;

/** One setting as a row of segments, one per option. A `silent` choice does not vibrate on its own, so turning vibration on vibrates and turning it off does not. */
function Choice<Option extends string>({ label, options, names, value, onValue, silent }: { label: string; options: readonly Option[]; names: Record<Option, string>; value: Option; onValue: (option: Option) => void; silent?: boolean }) {
  const colors = useColors();
  const { hue } = usePageColor();
  return (
    <View style={{ gap: 8 }}>
      <T weight="medium" style={{ fontSize: 14 }} muted>{label}</T>
      <View accessibilityRole="radiogroup" style={[styles.segments, { backgroundColor: colors.muted }]}>
        {options.map((one) => {
          const selected = one === value;
          return (
            <Press key={one} accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => onValue(one)} feel={silent ? null : undefined}
              style={[styles.segment, selected && { backgroundColor: hue }]}>
              <T weight={selected ? "semibold" : "medium"} style={{ color: selected ? colors.onPage : colors.foreground }}>{names[one]}</T>
            </Press>
          );
        })}
      </View>
    </View>
  );
}

function syncLine(status: Exclude<SyncStatus, { kind: "local" }>, language: KitchenLanguage): string {
  const text = TEXT[language];
  if (status.kind === "syncing") return text.syncing;
  if (status.kind === "offline") return text.offline;
  if (status.kind === "failed") return status.blocked ? text.failed : `${text.failed}: ${status.message}`;
  if (!status.syncedAt) return text.syncing;
  return text.synced(new Date(status.syncedAt).toLocaleTimeString(LOCALES[language], { hour: "2-digit", minute: "2-digit" }));
}

function List({ children }: { children: ReactNode }) {
  const colors = useColors();
  const rows = Array.isArray(children) ? children.flat().filter(Boolean) : [children];
  return (
    <View style={[styles.list, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {rows.map((row, index) => <View key={index} style={index ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border } : undefined}>{row}</View>)}
    </View>
  );
}

function Row({ icon: Icon, title, detail, onPress, trailing }: { icon?: LucideIcon; title: string; detail?: string; onPress?: () => void; trailing?: ReactNode }) {
  const colors = useColors();
  const body = <>
    {Icon ? <Icon size={20} color={colors.mutedForeground} /> : null}
    <View style={{ flex: 1, gap: 2 }}>
      <T weight="medium">{title}</T>
      {detail ? <T muted style={styles.small}>{detail}</T> : null}
    </View>
    {trailing ?? (onPress ? <ChevronRight size={18} color={colors.mutedForeground} /> : null)}
  </>;
  if (!onPress) return <View style={styles.row}>{body}</View>;
  return <Press accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}>{body}</Press>;
}

const styles = StyleSheet.create({
  section: { gap: 12, marginTop: 8 },
  small: { fontSize: 13 },
  card: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  list: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  sync: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 14 },
  segments: { flexDirection: "row", borderRadius: 14, padding: 4, gap: 4 },
  segment: { flex: 1, minHeight: 48, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  row: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 }
});
