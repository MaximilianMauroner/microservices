import { loggingDay, exercises, programs, workoutSession, type BodyshopAppSnapshot, type ExerciseId, type ProgramId, type Workout } from "@tools-platform/service/bodyshop-contract";
import { today as kitchenToday } from "@tools-platform/service/kitchen-contract";
import NetInfo from "@react-native-community/netinfo";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { ChevronRight, Play } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, View } from "react-native";
import { bodyshopApi } from "../../sync/api";
import { bodyStore } from "../../body/store";
import { localVault, vault } from "../../storage/vault";
import { DeviceWorkouts } from "../body/device-workouts";
import { Meta, Button, dayParts, Empty, Press, Screen, SearchField, T } from "../kit";
import { useLanguage, useText } from "../language";
import { tint, useColors } from "../theme";
import { openJournal, readTraining, visibleWorkouts } from "./journal";
import { History } from "./history";
import { Session } from "./session";
import { stepsFor, type Draft, type Journal } from "./model";
import { equipmentName, trainText } from "./text";

type Section = "programs" | "exercises" | "history";
type Selection = { program: ProgramId; single: null } | { program: null; single: ExerciseId };

function openDemo(id: ExerciseId) {
  router.push({ pathname: "/exercise-demo", params: { id } });
}

function Row({ title, detail, open }: { title: string; detail: string; open: () => void }) {
  const colors = useColors();
  return <Press accessibilityRole="button" onPress={open} style={{
    flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 10,
    borderBottomWidth: 1, borderColor: colors.border,
  }}>
    <T weight="medium" style={{ flex: 1 }}>{title}</T>
    <Meta style={{ maxWidth: "44%", textAlign: "right" }}>{detail}</Meta>
    <ChevronRight size={18} color={colors.mutedForeground} />
  </Press>;
}

export function Train({ local, history = [], trends, dayStartHour, olderThrough }: { local: boolean; olderThrough?: string; history?: readonly Workout[]; trends?: BodyshopAppSnapshot["trends"]; dayStartHour?: number }) {
  const today = local ? kitchenToday() : loggingDay(new Date(), dayStartHour);
  const text = useText(trainText);
  const language = useLanguage();
  const colors = useColors();
  const [section, setSection] = useState<Section>("programs");
  const [selection, select] = useState<Selection | null>(null);
  const [browsing, browse] = useState(false);
  const [query, search] = useState("");
  const [journal, setJournal] = useState<Journal | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, say] = useState<{ text: string; failed: boolean } | null>(null);
  const [recovery, setRecovery] = useState<Awaited<ReturnType<typeof readTraining>>>();
  const [attempt, retry] = useState(0);
  const working = useRef(false);
  const mounted = useRef(false);
  const controller = useRef<ReturnType<typeof openJournal> | null>(null);
  const sync = useRef<() => void>(() => undefined);
  const [conflicts, setConflicts] = useState<Record<string, Workout>>({});
  const [syncNote, setSyncNote] = useState<{ text: string; failed: boolean } | null>(null);

  useEffect(() => {
    let current = true;
    mounted.current = true;
    const send = bodyStore.actionSender();
    async function read() {
      const loaded = await readTraining(local, { local: localVault, account: vault });
      if (!current) return;
      if (loaded.damaged) { setRecovery(loaded); return; }
      setRecovery(undefined);
      const { saved, save, canUpload } = loaded;
      const opened = openJournal(saved, save, setJournal);
      controller.current = opened;
      setJournal(saved);
      say(null);
      if (canUpload) {
        sync.current = () => {
          void opened.sync(async (workout, original) => {
            const result = await send({ type: "workout.log", workout, original });
            if (current && !result.ok && result.currentWorkout?.id === workout.id) {
              const remote = result.currentWorkout;
              setConflicts(previous => ({ ...previous, [remote.id]: remote }));
            }
            return result;
          }).then(result => {
            if (current) setSyncNote(result.ok ? null : result.reason === "offline" ? { text: text.offline, failed: false } : { text: result.message || text.failed, failed: true });
          }).catch(() => { if (current) setSyncNote({ text: text.storage, failed: true }); });
        };
        sync.current();
      }
    }
    void read().catch(() => { if (current) say({ text: text.storage, failed: true }); });
    const connection = local ? undefined : NetInfo.addEventListener(state => { if (state.isConnected) sync.current(); });
    const foreground = local ? undefined : AppState.addEventListener("change", state => { if (state === "active") sync.current(); });
    return () => {
      current = false;
      mounted.current = false;
      controller.current?.close();
      controller.current = null;
      sync.current = () => undefined;
      connection?.();
      foreground?.remove();
    };
  }, [local, attempt, text.storage, text.failed, text.offline]);

  async function commit(change: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    say(null);
    try { await change(); } catch { if (mounted.current) say({ text: text.storage, failed: true }); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }
  function start(item: Selection) {
    if (!journal || journal.draft) return;
    void commit(async () => {
      const started = new Date();
      const day = local ? kitchenToday(started) : loggingDay(started, dayStartHour);
      const draft: Draft = { ...item, id: Crypto.randomUUID(), startedAt: started.toISOString(), day, sets: [] };
      await controller.current!.draft(draft);
      if (mounted.current) { select(null); browse(false); }
    });
  }
  function finish() {
    if (!journal?.draft?.sets.length) return;
    const draft = journal.draft;
    void commit(async () => {
      await controller.current!.finish(workoutSession.parse(draft));
      if (mounted.current) {
        setSection("history");
        say({ text: text.saved, failed: false });
        sync.current();
      }
    });
  }
  const [archive, setArchive] = useState<{ start: string; through?: string; rows: readonly Workout[] }>();
  const loaded = archive?.start === olderThrough ? archive : undefined;
  const through = loaded ? loaded.through : olderThrough;
  const remote = visibleWorkouts(loaded?.rows ?? [], history);
  const workouts = local ? journal?.history ?? [] : visibleWorkouts(remote, journal?.history ?? []);
  async function loadOlder() {
    if (!through || !olderThrough) return;
    const page = await bodyshopApi.workouts(through);
    if (!page.workouts) throw new Error("Missing workouts");
    setArchive({ start: olderThrough, through: page.olderWorkoutsThrough, rows: visibleWorkouts(loaded?.rows ?? [], page.workouts) });
  }
  const draft = journal?.draft;
  if (recovery) return <Screen title={text.title}>
    <T accessibilityRole="alert">{language === "de" ? "Das Trainingsprotokoll ist beschädigt. Das Original wird als Sicherung auf diesem Gerät behalten." : "The workout journal is damaged. Recovery keeps a backup of the original on this device."}</T>
    <T>{text.historyWindow} · {recovery.saved.history.length}</T>
    {message && <Status {...message} />}
    <Button disabled={busy} label={language === "de" ? "Lesbare Daten wiederherstellen" : "Recover readable data"} onPress={() => void commit(async () => {
      await recovery.recover();
      setRecovery(undefined);
      retry(n => n + 1);
    })} />
  </Screen>;
  if (!journal) return <Screen title={text.title}>{message
    ? <Empty title={message.text}><Button label={text.tryAgain} onPress={() => retry(n => n + 1)} /></Empty>
    : <Empty title={text.loading}><ActivityIndicator /></Empty>}</Screen>;

  if (draft && !browsing) return <Screen back={{ label: text.back, onPress: () => browse(true) }} title={draft.program ? programs[draft.program][language] : exercises[draft.single!][language]} facts={dayParts(draft.day, language).dayMonth}>
    {message && <Status {...message} />}
    <Session through={local ? undefined : through} draft={draft} history={workouts} busy={busy} demo={openDemo} finish={finish}
      update={next => void commit(() => controller.current!.draft(next))}
      correct={next => controller.current!.draft(next)} />
  </Screen>;

  const selected = selection && (selection.program ? programs[selection.program] : exercises[selection.single!]);
  if (selection && selected) {
    const steps = stepsFor(selection);
    return <Screen title={selected[language]} back={{ label: text.back, onPress: () => select(null) }}>
      {message && <Status {...message} />}
      {local && <Meta>{text.local}</Meta>}
      <Button label={draft ? text.open : text.start} disabled={busy} onPress={() => draft ? browse(false) : start(selection)} />
      {steps.map((step, index) => {
        const exercise = exercises[step.exercise];
        return <View key={index} style={{ gap: 8, paddingVertical: 12 }}>
          <T weight="semibold">{index + 1}. {exercise[language]}</T>
          <T muted>{step.sets} × {step.target} {exercise.unit === "seconds" ? text.seconds : text.reps}{step.eachSide ? " " + text.side : ""}{step.rest ? ` · ${text.rest} ${step.rest} ${text.seconds}` : ""}</T>
          <Button compact tone="outline" icon={Play} label={text.demo} onPress={() => openDemo(step.exercise)} />
        </View>;
      })}
    </Screen>;
  }
  const matches = (Object.keys(exercises) as ExerciseId[]).filter(id =>
    [exercises[id].en, exercises[id].de, equipmentName(exercises[id].equipment, language)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a, b) => exercises[a][language].localeCompare(exercises[b][language]));
  return <Screen title={text.title}>
    <View style={{ flexDirection: "row", gap: 4, padding: 4, borderRadius: 12, backgroundColor: colors.muted }}>
      {(["programs", "exercises", "history"] as const).map(key =>
        <Press key={key} accessibilityRole="tab" accessibilityState={{ selected: section === key }}
          onPress={() => { setSection(key); say(null); }} style={{ flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center",
            borderRadius: 9, backgroundColor: section === key ? tint(colors.pageInk.train, 16, colors.card) : "transparent" }}>
          <T weight={section === key ? "semibold" : "regular"}>{text[key]}</T>
        </Press>)}
    </View>
    {message && <Status {...message} />}
    {draft && <Button label={text.open} onPress={() => browse(false)} />}
    {section === "programs" && <View>{(Object.keys(programs) as ProgramId[]).map(id => {
      const p = programs[id];
      return <Row key={id} title={p[language]} detail={text.exerciseCount(new Set(p.steps.map(step => step.exercise)).size)}
        open={() => select({ program: id, single: null })} />;
    })}</View>}
    {section === "exercises" && <><SearchField value={query} onValue={search} label={text.search} />
      <View>{matches.map(id => <Row key={id} title={exercises[id][language]} detail={equipmentName(exercises[id].equipment, language)}
        open={() => select({ program: null, single: id })} />)}</View>
      {!matches.length && <T muted>{text.noHits}</T>}
    </>}
    {section === "history" && <>
      {!local && journal.history.length > 0 && <View style={{ gap: 8 }}><Status {...syncNote ?? { text: text.pending, failed: false }} />
        <Button tone="outline" label={text.retry} onPress={() => sync.current()} /></View>}
      <History conflicts={conflicts} resolve={(remote, keepDevice) => void commit(async () => {
        await controller.current!.resolve(remote, keepDevice);
        setConflicts(previous => {
          const next = { ...previous };
          delete next[remote.id];
          return next;
        });
        sync.current();
      })} workouts={workouts} loadOlder={through ? loadOlder : undefined} today={today} trends={trends} pending={local ? [] : journal.history}
        correct={async (original, workout) => {
          if (local || journal.history.some(one => one.id === workout.id)) {
            await controller.current!.correct(workout, !local);
            sync.current();
          } else {
            const result = await bodyStore.act({ type: "workout.correct", original, workout });
            if (!result.ok) throw new Error(result.message ?? text.failed);
            setArchive(current => current && { ...current, rows: current.rows.map(row => row.id === workout.id ? workout : row) });
          }
        }} /><DeviceWorkouts /></>}
  </Screen>;
}

function Status({ text, failed }: { text: string; failed: boolean }) {
  const colors = useColors();
  return <T accessibilityRole={failed ? "alert" : undefined} accessibilityLiveRegion="polite" style={failed ? { color: colors.destructive } : undefined}>{text}</T>;
}
