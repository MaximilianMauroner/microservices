import NetInfo from "@react-native-community/netinfo";
import { type KitchenSnapshot, parseLines, scannedInput, matchScannedIngredient, parseStockAmount, parseRecipeInput, nativeKitchenAction, today as kitchenToday } from "@tools-platform/service/kitchen-contract";
import * as Crypto from "expo-crypto";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { loggingDay, type BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import { bodyStore, useBody } from "./body/store";
import { healthSync } from "./health/sync";
import { Offline, signIn as openSignIn, signOut as endSession, SignedOut, storedAccount } from "./auth/session";
import { localVault, wipeVault, vault } from "./storage/vault";
import { allowKitchenNetwork, kitchenApi } from "./sync/api";
import { createSyncEngine, type SyncState } from "./sync/engine";
import type { DraftLine } from "./ui/lines";
import type { QueuedAction } from "./sync/model";
import { project } from "./sync/project";
import { createLocalEngine } from "./sync/local";
import { createKitchenSession } from "./kitchen-session";
import { HapticsContext, parseVibration, setVibration, type Vibration } from "./ui/haptics";
import { type KitchenLanguage, LanguageContext, pickLanguage } from "./ui/language";
import { type DemoBody, demoBody } from "./ui/train/viewer-document";

const kitchenSession = createKitchenSession({
  accountEngine: createSyncEngine({ vault, api: kitchenApi, project, diaryChanged: () => { void bodyStore.refresh(); void healthSync.sync(); }, newId: () => Crypto.randomUUID(), isSignedOut: (error) => error instanceof SignedOut, isOffline: (error) => error instanceof Offline }),
  localEngine: createLocalEngine({ vault: localVault, newId: () => Crypto.randomUUID() }),
  accountVault: vault, localVault, wipeAccount: wipeVault,
  auth: { storedAccount, signIn: openSignIn, signOut: endSession },
  allowNetwork: allowKitchenNetwork,
});

type AppContextValue = ReturnType<typeof kitchenSession.getState> & Pick<typeof kitchenSession, "signIn" | "signOut" | "openLocal" | "showSignIn" | "openKitchen">;

// Bodyshop belongs to the signed-in account. The session publishes every step, also the short `loading` between two
// accounts, so the last account's day is gone before the next one opens.
let bodySession: string | null = null;
kitchenSession.subscribe(() => {
  const { session } = kitchenSession.getState();
  if (session === bodySession) return;
  bodySession = session;
  if (session === "signed-in") {
    void bodyStore.load();
    void healthSync.connectSession(() => void bodyStore.refresh());
  } else {
    healthSync.clearSession();
    bodyStore.reset();
  }
});

const AppContext = createContext<AppContextValue | null>(null);

type RecipeDraft = { name: string; servings: number; minutes: string; instructions: string; lines: DraftLine[] };
const Drafts = createContext<Map<string, RecipeDraft> | null>(null);
export function useRecipeDrafts() {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Recipe drafts require an open session.");
  return drafts;
}

export async function saveKitchenEdit(kitchenId: string, action: Extract<QueuedAction, { type: "plan.customize" | "ingredient.scan" }>) {
  const before = kitchenSession.getSyncState();
  const original = before.view?.kitchens.find(k => k.kitchen.id === kitchenId);
  if (!original || !nativeKitchenAction.safeParse(action).success) return false;
  const check = (kitchen: KitchenSnapshot) => {
    if (action.type === "plan.customize") {
      const expected = parseLines(action.lines);
      const meal = kitchen.plan.find(row => row.id === action.id);
      return meal?.custom && !meal.cooked && meal.lines.length === expected.length && meal.lines.every((row, i) => {
        const input = expected[i]!;
        return row.ingredientId === input.ingredientId && row.amount === input.amount && row.note === input.note;
      });
    }
    const match = matchScannedIngredient(original.ingredients, action.scan);
    const input = scannedInput(match, action.scan);
    const id = match?.id ?? action.createId;
    const saved = kitchen.ingredients.find(row => row.id === id);
    const stock = (snapshot: KitchenSnapshot) => snapshot.stock.find(row => row.ingredientId === id)?.amount ?? 0;
    return saved && saved.name === input.name && saved.unit === input.unit && saved.product?.code === input.product?.code
      && Object.entries(input.nutrition).every(([key, value]) => (saved.nutrition[key as keyof typeof input.nutrition] ?? null) === value)
      && (action.stock === undefined || stock(kitchen) === parseStockAmount(stock(original) + action.stock));
  };
  await kitchenSession.change(kitchenId, action);
  const after = kitchenSession.getSyncState();
  const saved = after.view?.kitchens.find(k => k.kitchen.id === kitchenId);
  return !!saved && !after.notices.some(n => "unsaved" in n && !before.notices.includes(n)) && !!check(saved);
}

/** Wait for the vault before closing the editor. Invalid projections never create a recipe. */
export async function saveRecipe(kitchenId: string, action: Extract<QueuedAction, { type: "recipe.save" }>) {
  const before = kitchenSession.getSyncState();
  if (!nativeKitchenAction.safeParse(action).success) return false;
  const expected = parseRecipeInput(action);
  await kitchenSession.change(kitchenId, action);
  const after = kitchenSession.getSyncState();
  if (after.notices.some(n => "unsaved" in n && !before.notices.includes(n))) return false;
  const kitchen = after.view?.kitchens.find(k => k.kitchen.id === kitchenId);
  const saved = kitchen?.recipes.find(recipe => recipe.id === (action.id ?? action.createId));
  return !!saved && saved.name === expected.name && saved.servings === expected.servings
    && saved.minutes === expected.minutes && saved.instructions === expected.instructions
    && saved.lines.length === expected.lines.length && saved.lines.every((line, index) => {
      const input = expected.lines[index]!;
      return line.ingredientId === input.ingredientId && line.amount === input.amount && line.note === input.note;
    });
}

export function AppProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(kitchenSession.subscribe, kitchenSession.getState);
  const drafts = useMemo(() => new Map<string, RecipeDraft>(), [state.session]);
  const [language, setLanguage] = useState<KitchenLanguage>(() => pickLanguage(null));
  const [vibration, setVibrationState] = useState<Vibration>("on");
  const [bodyshopShown, setBodyshopShown] = useState(true);
  const [demoBodyChoice, setDemoBodyChoice] = useState<DemoBody>("male-average");

  useEffect(() => { void kitchenSession.start().catch(() => undefined); }, []);

  useEffect(() => {
    let current = true;
    void Promise.all([kitchenSession.setting("language"), kitchenSession.setting("haptics"), kitchenSession.setting(BODYSHOP_SHOWN), kitchenSession.setting(DEMO_BODY)]).then(([savedLanguage, savedVibration, savedBodyshop, savedBody]) => {
      if (!current) return;
      setLanguage(pickLanguage(savedLanguage));
      setDemoBodyChoice(demoBody(savedBody));
      setBodyshopShown(savedBodyshop !== "hidden");
      setVibration(parseVibration(savedVibration));
      setVibrationState(parseVibration(savedVibration));
    }).catch(() => undefined);
    return () => { current = false; };
  }, [state.session]);

  useEffect(() => {
    if (state.session !== "signed-in") return;
    const app = AppState.addEventListener("change", (next) => {
      kitchenSession.onAppState(next);
      if (next === "active") {
        void bodyStore.refresh();
        void healthSync.sync();
      }
    });
    let lastBoundary: string | undefined;
    const rollover = setInterval(() => {
      const { snapshot } = bodyStore.getState();
      if (!snapshot) return;
      const day = loggingDay(new Date(), snapshot.dayStartHour);
      if (day !== snapshot.today && day !== lastBoundary) {
        lastBoundary = day;
        void bodyStore.refresh();
      }
    }, 60_000);
    let online: boolean | null = null;
    const net = NetInfo.addEventListener(({ isConnected }) => {
      kitchenSession.onConnectivity(isConnected);
      if (isConnected && online === false) {
        void bodyStore.refresh();
        void healthSync.sync();
      }
      online = isConnected;
    });
    return () => { clearInterval(rollover); app.remove(); net(); };
  }, [state.session]);

  const value = useMemo<AppContextValue>(() => ({
    ...state,
    signIn: kitchenSession.signIn,
    signOut: kitchenSession.signOut,
    openLocal: kitchenSession.openLocal,
    showSignIn: kitchenSession.showSignIn,
    openKitchen: kitchenSession.openKitchen,
  }), [state]);

  const languageValue = useMemo(() => ({
    language,
    setLanguage(next: KitchenLanguage) {
      setLanguage(next);
      void kitchenSession.saveSetting("language", next);
    }
  }), [language]);

  const hapticsValue = useMemo(() => ({
    vibration,
    setVibration(next: Vibration) {
      setVibration(next);
      setVibrationState(next);
      void kitchenSession.saveSetting("haptics", next);
    }
  }), [vibration]);

  const bodyshopValue = useMemo(() => ({
    shown: bodyshopShown,
    setShown(next: boolean) {
      setBodyshopShown(next);
      void kitchenSession.saveSetting(BODYSHOP_SHOWN, next ? "shown" : "hidden");
    }
  }), [bodyshopShown]);

  const demoBodyValue = useMemo(() => ({
    body: demoBodyChoice,
    setBody(next: DemoBody) {
      setDemoBodyChoice(next);
      void kitchenSession.saveSetting(DEMO_BODY, next);
    }
  }), [demoBodyChoice]);

  return (
    <AppContext.Provider value={value}><Drafts.Provider value={drafts}>
      <LanguageContext.Provider value={languageValue}><HapticsContext.Provider value={hapticsValue}><BodyshopContext.Provider value={bodyshopValue}><DemoBodyContext.Provider value={demoBodyValue}>{children}</DemoBodyContext.Provider></BodyshopContext.Provider></HapticsContext.Provider></LanguageContext.Provider>
    </Drafts.Provider></AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp needs AppProvider.");
  return value;
}

/** Separate from the Body store, which caches its snapshot under `bodyshop`. */
const BODYSHOP_SHOWN = "bodyshop-shown";
const BodyshopContext = createContext<{ shown: boolean; setShown: (shown: boolean) => void }>({ shown: true, setShown: () => undefined });

const DEMO_BODY = "demo-body";
const DemoBodyContext = createContext<{ body: DemoBody; setBody: (body: DemoBody) => void }>({ body: "male-average", setBody: () => undefined });

/** The body type the exercise demos show. The demo page picks it; the app keeps it for the next demo. */
export function useDemoBody(): Readonly<{ body: DemoBody; setBody: (body: DemoBody) => void }> {
  return useContext(DemoBodyContext);
}

/** Bodyshop is `none` without an account that has it, and `hidden` when the person turned it off in Profile. */
export type BodyshopAccess = "none" | "hidden" | "shown";

/** Whether Bodyshop shows, and its day only while it does. Every Kitchen page that offers Bodyshop reads it here. */
export function useBodyshop(): Readonly<{ access: BodyshopAccess; snapshot: BodyshopAppSnapshot | null; setShown: (shown: boolean) => void }> {
  const { session } = useApp();
  const { snapshot, status } = useBody();
  const { shown, setShown } = useContext(BodyshopContext);
  const access: BodyshopAccess = session !== "signed-in" || status === "no-access" ? "none" : shown ? "shown" : "hidden";
  return { access, snapshot: access === "shown" && status !== "unknown" ? snapshot : null, setShown };
}

export function useSync(): SyncState & { sync: () => Promise<void>; dismiss: (clientActionId: string) => Promise<void> } {
  const state = useSyncExternalStore(kitchenSession.subscribe, kitchenSession.getSyncState);
  return { ...state, sync: kitchenSession.sync, dismiss: kitchenSession.dismiss };
}

export type OpenKitchen = Readonly<{
  kitchen: KitchenSnapshot;
  kitchens: readonly KitchenSnapshot[];
  today: string;
  planFrom: string;
  /** Shows an edit at once and stores it in the active kitchen mode. */
  change: (action: QueuedAction) => void;
}>;

/** The active kitchen with in-flight edits. Account kitchens need a first sync; local kitchens start empty. */
export function useKitchen(): OpenKitchen | null {
  const { kitchenId } = useApp();
  const { view } = useSync();
  const local = useToday();
  return useMemo(() => {
    if (!view?.kitchens.length) return null;
    const kitchen = view.kitchens.find((one) => one.kitchen.id === kitchenId) ?? view.kitchens[0]!;
    return { kitchen, kitchens: view.kitchens, today: local > view.today ? local : view.today, planFrom: view.planFrom, change: (action) => void kitchenSession.change(kitchen.kitchen.id, action) };
  }, [view, kitchenId, local]);
}

/** The phone's day in the Tools time zone. Offline, the snapshot's day gets old, and a screen can stay open past midnight. */
function useToday(): string {
  const [day, setDay] = useState(kitchenToday);
  useEffect(() => {
    const timer = setInterval(() => setDay(kitchenToday()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return day;
}
