import { byGroupOrder, addDays, UNSORTED_SECTION } from "@tools-platform/service/kitchen-contract";
import { Dumbbell, Apple, Share as ShareIos, Share2, ChartNoAxesCombined, CalendarDays, ChevronLeft, ChevronRight, CookingPot, type LucideIcon, Search, ShoppingBasket, Sun, UserRound, Utensils, Weight, X } from "lucide-react-native";
import { router, useFocusEffect, useIsFocused } from "expo-router";
import { Children, createContext, isValidElement, type ReactNode, type RefObject, useCallback, useContext, useEffect, useReducer, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, type PressableProps, type PressableStateCallbackType, FlatList, RefreshControl, type RefreshControlProps, ScrollView, type ScrollViewInstance, StyleSheet, Text, type TextProps, TextInput, type TextInputProps, View, type ViewStyle } from "react-native";
import { GestureDetector, GestureHandlerRootView, usePanGesture } from "react-native-gesture-handler";
import Animated, { FadeIn, FadeOut, LinearTransition, ReduceMotion, useReducedMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { bodyStore } from "../body/store";
import { useSync } from "../state";
import { useLocalText } from "./local-mode";
import { type Feel, haptic } from "./haptics";
import type { QueuedAction } from "../sync/model";
import { type KitchenLanguage, LOCALES, useText } from "./language";
import { type Colors, FONT, groupColor, ink, type PageKey, RADIUS, tint, useColors } from "./theme";
import { useByStatus } from "./use-by";
import { useSyncAlert } from "./kitchen/sync-alert";
import { useContentLayout, useWindowLayout } from "./responsive";

/** Kitchen plans, buys, and cooks. Body is Bodyshop: what a person eats and weighs. Each mode has its own tabs. */
export type Mode = "kitchen" | "body";

export const TABS = [
  { key: "today", route: "index", mode: "kitchen", icon: Sun },
  { key: "week", route: "week", mode: "kitchen", icon: CalendarDays },
  { key: "shopping", route: "shopping", mode: "kitchen", icon: ShoppingBasket },
  { key: "kitchen", route: "kitchen", mode: "kitchen", icon: CookingPot },
  { key: "day", route: "body", mode: "body", icon: Utensils },
  { key: "foods", route: "foods", mode: "body", icon: Apple },
  { key: "weight", route: "weight", mode: "body", icon: Weight },
  { key: "train", route: "train", mode: "body", icon: Dumbbell },
  { key: "insights", route: "insights", mode: "body", icon: ChartNoAxesCombined },
] as const satisfies readonly { key: PageKey; route: string; mode: Mode; icon: LucideIcon }[];

const en = {
  tabs: { week: ["Week", "Week"], shopping: ["Shopping list", "Shop"], kitchen: ["Kitchen", "Kitchen"], today: ["Today", "Today"], day: ["Day", "Day"], foods: ["Foods", "Foods"], weight: ["Weight", "Weight"], insights: ["Insights", "Insights"], train: ["Train", "Train"] } as Record<PageKey, [string, string]>,
  profile: "Profile",
  search: "Search",
  back: "Back",
  close: "Close",
  fewer: (label: string) => `Fewer ${label.toLowerCase()}`,
  more: (label: string) => `More ${label.toLowerCase()}`,
  thisWeek: "This week",
  nextWeek: "Next week",
  previousWeek: "Previous week",
  lastWeek: "Last week",
  range: (from: string, to: string) => `${from} to ${to}`,
  pastUseBy: (day: string) => `Past use-by (${day})`,
  useToday: "Use today",
  useTomorrow: "Use by tomorrow",
  useBy: (day: string) => `Use by ${day}`,
  other: "Other",
  share: "Share",
  clearSearch: "Clear search",
  actionsFor: (name: string) => `Actions for ${name}`,
  undo: "Undo",
  refused: (message: string) => `Not saved: ${message}`,
  unsaved: "Not saved. The phone could not store this change. Try it again."
};
const TEXT: Record<KitchenLanguage, typeof en> = {
  en,
  de: {
    tabs: { week: ["Woche", "Woche"], shopping: ["Einkaufsliste", "Einkauf"], kitchen: ["Küche", "Küche"], today: ["Heute", "Heute"], day: ["Tag", "Tag"], foods: ["Lebensmittel", "Essen"], weight: ["Gewicht", "Gewicht"], insights: ["Auswertung", "Auswertung"], train: ["Training", "Training"] },
    profile: "Profil",
    search: "Suche",
    back: "Zurück",
    close: "Schließen",
    fewer: (label: string) => `Weniger ${label}`,
    more: (label: string) => `Mehr ${label}`,
    thisWeek: "Diese Woche",
    nextWeek: "Nächste Woche",
    previousWeek: "Vorherige Woche",
    lastWeek: "Letzte Woche",
    range: (from: string, to: string) => `${from} bis ${to}`,
    pastUseBy: (day: string) => `Abgelaufen (${day})`,
    useToday: "Heute verbrauchen",
    useTomorrow: "Bis morgen verbrauchen",
    useBy: (day: string) => `Verbrauchen bis ${day}`,
    other: "Sonstiges",
    share: "Teilen",
    clearSearch: "Suche löschen",
    actionsFor: (name: string) => `Aktionen für ${name}`,
    undo: "Rückgängig",
    refused: (message: string) => `Nicht gespeichert: ${message}`,
    unsaved: "Nicht gespeichert. Das Telefon konnte diese Änderung nicht speichern. Versuch es noch einmal."
  }
};

export function useKitText() {
  return useText(TEXT);
}

/** The open page. Its produce color tints the title badge, the main buttons, and the sheets. */
export const PageContext = createContext<PageKey>("week");

export function usePageColor(): { hue: string; ink: string } {
  const colors = useColors();
  const page = useContext(PageContext);
  return { hue: colors.page[page], ink: colors.pageInk[page] };
}

/**
 * A tap target. Android shows the Material ripple and iOS fades the target, so `pressed` in a style function is true
 * only on iOS. `ripple` sets the ripple color on a filled surface. Each press vibrates as firm as its `feel`: a checkbox,
 * radio, or switch toggles, and anything else taps. A `feel` of null does not vibrate.
 */
export function Press({ style, ripple, feel, onPress, ...props }: PressableProps & { ripple?: string; feel?: Feel | null }) {
  const colors = useColors();
  const fade = Platform.OS === "ios";
  const toggles = props.accessibilityRole === "checkbox" || props.accessibilityRole === "radio" || props.accessibilityRole === "switch";
  return (
    <Pressable android_ripple={{ color: ripple ?? colors.ripple, foreground: true }}
      style={typeof style === "function" ? (state: PressableStateCallbackType) => [{ minHeight: 48, minWidth: 48 }, style({ ...state, pressed: fade && state.pressed })] : [{ minHeight: 48, minWidth: 48 }, style]} {...props}
      onPress={onPress && ((event) => { if (feel !== null) haptic(feel ?? (toggles ? "toggle" : "tap")); onPress(event); })} />
  );
}

/** Text in Instrument Sans. `weight` picks the font file, because React Native has no variable font weight. */
export function T({ weight = "regular", muted, style, ...props }: TextProps & { weight?: keyof typeof FONT; muted?: boolean }) {
  const colors = useColors();
  return <Text textBreakStrategy="balanced" {...props} style={[{ fontFamily: FONT[weight], color: muted ? colors.mutedForeground : colors.foreground, fontSize: 15 }, style]} />;
}

/** A food group on a page: its label, then its rows in one panel of its color. */
export type ListGroup = Readonly<{ key: string; label: string; color: string; count?: number; rows: readonly Readonly<{ key: string; node: ReactNode }>[] }>;

/** The tab navigator gives each tab page the mode pill and the notice that the pill raised. */
export type TabChrome = Readonly<{ pill: ReactNode; notice: Notice | null; clearNotice: () => void }>;
export const TabChromeContext = createContext<TabChrome | null>(null);

/** The back link above a page title. */
export function BackLink({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8}
      style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}>
      <ChevronLeft size={24} color={colors.foreground} />
      <T weight="medium" style={{ fontSize: 16 }}>{label}</T>
    </Press>
  );
}

/** `aside` sits beside the title on a page with a back link, where tab pages show Search and Profile. */
export function Screen({ title, facts, actions, aside, back, fab, toolbar, floating, groups, children, top, fullWidth = false }: {
  title: ReactNode; facts?: ReactNode; actions?: ReactNode; aside?: ReactNode; back?: { label: string; onPress: () => void }; fab?: ReactNode; toolbar?: ReactNode; floating?: ReactNode;
  groups?: readonly ListGroup[]; children?: ReactNode; top?: ReactNode; fullWidth?: boolean;
}) {
  const colors = useColors();
  const typing = useKeyboardOpen();
  const insets = useSafeAreaInsets();
  const layout = useContentLayout();
  const contentWidth = fullWidth ? layout.contentWidth : Math.min(720, layout.contentWidth);
  const chrome = useContext(TabChromeContext);
  const focused = useIsFocused();
  const notice = chrome?.notice && focused ? <Snackbar notice={chrome.notice} onUndo={() => undefined} onDone={chrome.clearNotice} /> : floating;
  const contentStyle: ViewStyle = {
    width: "100%", maxWidth: contentWidth + 2 * layout.gutter, alignSelf: "center", paddingHorizontal: layout.gutter,
    paddingBottom: (fab ? FAB_ROOM : 32) + (toolbar ? 0 : layout.bottomInset),
  };
  const header = (
    <View style={styles.page}>
      {back ? <BackLink {...back} /> : null}
      <View style={styles.header}>
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
          {typeof title === "string" ? <T weight="semibold" accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit
            style={[styles.title, layout.short && { fontSize: 26 }]}>{title}</T> : title}
        </View>
        {back ? aside : <>{chrome?.pill}<HeaderActions /></>}
      </View>
      {facts || actions ? <View style={[styles.actions, { marginTop: -8 }]}>
        {facts ? <View style={{ flexGrow: 1, flexBasis: 200 }}>{typeof facts === "string" ? <T muted style={{ fontSize: 14 }}>{facts}</T> : facts}</View> : null}
        {actions}
      </View> : null}
      {top}
      {children}
    </View>
  );
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ flex: 1 }}>
        {groups ? (
          <FlatList data={listItems(groups)} keyExtractor={(item) => item.key} renderItem={({ item }) => <ListCell item={item} />}
            windowSize={5} ListHeaderComponent={header}
            contentContainerStyle={contentStyle}
            showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" refreshControl={<SyncRefresh />} />
        ) : (
          <ScrollView contentContainerStyle={contentStyle} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" refreshControl={<SyncRefresh />}>
            {header}
          </ScrollView>
        )}
        {toolbar ? (
          <Svg pointerEvents="none" width="100%" height={FADE} style={styles.fade}>
            <Defs><LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={colors.background} stopOpacity={0} /><Stop offset="1" stopColor={colors.background} stopOpacity={1} /></LinearGradient></Defs>
            <Rect width="100%" height={FADE} fill="url(#fade)" />
          </Svg>
        ) : null}
        {notice || fab ? <View pointerEvents="box-none" style={[styles.floating, { left: layout.gutter, right: layout.gutter, bottom: 16 + (toolbar ? 0 : layout.bottomInset) }]}>
          <View pointerEvents="box-none" style={{ width: "100%", maxWidth: 560, alignItems: "flex-end", gap: 12 }}>{notice}{typing ? null : fab}</View>
        </View> : null}
      </View>
      {toolbar ? <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.card }}>
        <View style={[styles.toolbar, { width: "100%", maxWidth: 640, alignSelf: "center", paddingBottom: 12 + insets.bottom }]}>{toolbar}</View>
      </View> : null}
    </KeyboardAvoidingView>
  );
}

/** While the keyboard is open, a floating action would cover the field above it. */
function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => setOpen(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setOpen(false));
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  return open;
}

function HeaderActions() {
  const text = useKitText();
  const alert = useSyncAlert();
  const colors = useColors();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <Button tone="ghost" icon={Search} accessibilityLabel={text.search} onPress={() => router.navigate("/search")} />
    <View>
      <Button tone="ghost" icon={UserRound} accessibilityLabel={alert ? `${text.profile}, ${alert.label}` : text.profile} onPress={() => router.navigate("/settings")} />
      {alert ? <View pointerEvents="none" style={{ position: "absolute", right: 8, top: 8, width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: colors.background, backgroundColor: alert.warn ? colors.destructive : colors.mutedForeground }} /> : null}
    </View>
  </View>;
}

/** The ripple on a button filled with a page color, whose content is white. */
const ON_COLOR_RIPPLE = "rgba(255,255,255,0.24)";

/** The height of the fade over the end of the visible content, above the toolbar. */
const FADE = 40;

/** The height of the fade where sheet content scrolls under the sheet footer. */
const SHEET_FADE = 28;

/** Room under the content of a tab page, so its last row can scroll above the floating button. */
const FAB_ROOM = 96;

/** The one main action of a tab page: an extended floating action button at the end, above the tab bar. */
export function FloatingButton({ label, icon: Icon, onPress }: { label: string; icon: LucideIcon; onPress: () => void }) {
  const { hue } = usePageColor();
  const colors = useColors();
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} onPress={onPress} feel="firm" ripple={ON_COLOR_RIPPLE} style={({ pressed }) => [styles.fab, { backgroundColor: hue, opacity: pressed ? 0.85 : 1 }]}>
      <Icon size={22} color={colors.onPage} />
      <T weight="semibold" style={{ color: colors.onPage, fontSize: 16 }}>{label}</T>
    </Press>
  );
}

/** An action in a docked toolbar. The actions share the width of the toolbar. */
export function ToolbarButton({ label, icon: Icon, onPress, tone = "primary" }: { label: string; icon: LucideIcon; onPress: () => void; tone?: "primary" | "outline" }) {
  const colors = useColors();
  const { hue } = usePageColor();
  const look = buttonLook(tone, colors, hue);
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} onPress={onPress} feel={tone === "primary" ? "firm" : "tap"} ripple={tone === "primary" ? ON_COLOR_RIPPLE : undefined}
      style={({ pressed }) => [styles.toolbarButton, look, pressed && { opacity: 0.8 }]}>
      <Icon size={20} color={look.color} />
      <T weight="semibold" textBreakStrategy="simple" style={{ color: look.color, fontSize: 16, flexShrink: 1, textAlign: "center" }}>{label}</T>
    </Press>
  );
}

/** The platform's share icon, for sending a page's content to other apps. */
export function ShareButton({ onPress }: { onPress: () => void }) {
  const text = useKitText();
  return <Button tone="outline" compact icon={Platform.OS === "ios" ? ShareIos : Share2} accessibilityLabel={text.share} onPress={onPress} />;
}

/** The previous and next week arrows, for the title row of a week page. */
/** Previous and next arrows for a stepped page, such as a week or a day. */
export function StepNav({ canGoBack = true, canGoForward = true, labels, onStep }: {
  canGoBack?: boolean; canGoForward?: boolean; labels?: readonly [string, string]; onStep: (step: -1 | 1) => void;
}) {
  const colors = useColors();
  const text = useKitText();
  const [back, forward] = labels ?? [text.previousWeek, text.nextWeek];
  return (
    <View style={[styles.stepNav, { borderColor: colors.controlBorder, backgroundColor: colors.control }]}>
      {([[-1, ChevronLeft, back], [1, ChevronRight, forward]] as const).map(([step, Icon, label]) => {
        const disabled = step === -1 ? !canGoBack : !canGoForward;
        return (
          <Press key={step} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={() => onStep(step)}
            style={({ pressed }) => [styles.step, { opacity: disabled ? 0.35 : pressed ? 0.6 : 1 }]}>
            <Icon size={22} color={colors.foreground} />
          </Press>
        );
      })}
    </View>
  );
}

export type Notice = Readonly<{ message: string; undo?: readonly QueuedAction[]; action?: { label: string; run: () => void } }>;

const SNACKBAR_MS = 6000;

/** Results the person has seen in a snackbar on some page. The Kitchen tab keeps the full list until dismissed. */
const seenResults = new Set<string>();

/**
 * The last notice of a page, above its floating button. A notice with Undo stays until the user acts, swipes it away,
 * makes the next change, or leaves the page (Material 3: snackbars with actions do not close by themselves). A notice
 * without an action closes after a few seconds, or later when the phone's accessibility settings ask for more time.
 * A change that did not happen (the server refused it, or the phone could not store it) shows here once, on the open
 * page, and replaces the page's own notice, whose Undo would no longer be true.
 */
export function Snackbar({ notice, onUndo, onDone }: { notice: Notice | null; onUndo: (action: QueuedAction) => void; onDone: () => void }) {
  const colors = useColors();
  const text = useKitText();
  const { ink: pageInk } = usePageColor();
  const { notices } = useSync();
  const [focused, setFocused] = useState(false);
  const [, seen] = useReducer((count: number) => count + 1, 0);
  const done = useRef(onDone);
  done.current = onDone;
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => { setFocused(false); done.current(); };
  }, []));
  const result = focused ? [...notices].reverse().find((one) => !seenResults.has(one.clientActionId)) : undefined;
  useEffect(() => { if (result) done.current(); }, [result?.clientActionId]);
  const shown: Notice | null = result ? { message: "unsaved" in result ? text.unsaved : text.refused(result.message) } : notice;
  const close = useRef(() => undefined as void);
  close.current = () => {
    if (!result) return done.current();
    seenResults.add(result.clientActionId);
    seen();
  };
  const closeNow = useCallback(() => close.current(), []);
  useEffect(() => {
    if (!shown || shown.undo || shown.action) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    void AccessibilityInfo.getRecommendedTimeoutMillis(SNACKBAR_MS).then((ms) => { if (live) timer = setTimeout(closeNow, ms); });
    return () => { live = false; clearTimeout(timer); };
  }, [shown?.message, shown?.undo, shown?.action]);
  const shift = useSharedValue(0);
  useEffect(() => { shift.value = 0; }, [shown?.message, shift]);
  const away = usePanGesture({
    activeOffsetX: [-12, 12],
    failOffsetY: [-12, 12],
    onUpdate: (event) => { shift.value = event.translationX; },
    onDeactivate: (event) => {
      if (!event.canceled && (Math.abs(event.translationX) > SNACKBAR_AWAY.distance || Math.abs(event.velocityX) > SNACKBAR_AWAY.velocity)) {
        shift.value = withTiming(Math.sign(event.translationX || event.velocityX) * 600, { duration: 160 });
        scheduleOnRN(haptic, "tap");
        scheduleOnRN(closeNow);
      } else shift.value = withSpring(0, { damping: 20, stiffness: 240 });
    },
  });
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: shift.value }], opacity: 1 - Math.min(Math.abs(shift.value) / 400, 0.6) }));
  if (!shown) return null;
  return (
    <GestureDetector gesture={away}>
      <Animated.View accessibilityLiveRegion="polite" style={[styles.snackbar, { backgroundColor: result ? tint(colors.destructive, 14, colors.card) : colors.muted, borderColor: result ? colors.destructive : colors.border }, slide]}>
        <T style={{ flexGrow: 1, flexBasis: 180, fontSize: 14, paddingVertical: 10 }}>{shown.message}</T>
        {shown.undo ? (
          <Press accessibilityRole="button" onPress={() => { shown.undo!.forEach(onUndo); onDone(); }} style={styles.snackAction}>
            <T weight="semibold" style={{ color: pageInk }}>{text.undo}</T>
          </Press>
        ) : null}
        {shown.action ? <Press accessibilityRole="button" onPress={() => { onDone(); shown.action!.run(); }} style={styles.snackAction}><T weight="semibold" style={{ color: pageInk }}>{shown.action.label}</T></Press> : null}
      </Animated.View>
    </GestureDetector>
  );
}

/** How far sideways, or how fast, a drag on the snackbar must go for the release to close it. */
const SNACKBAR_AWAY = { distance: 80, velocity: 800 };

/**
 * Pull to sync, for the `refreshControl` of a scroll view. Only a pull shows the spinner, because a sync also runs
 * after every change. Android puts the scroll view inside this control, so the props it gets go on to RefreshControl.
 */
export function SyncRefresh(props: Omit<RefreshControlProps, "refreshing" | "onRefresh">) {
  const { sync, mode } = useSync();
  const localText = useLocalText();
  const colors = useColors();
  const { ink: pageInk } = usePageColor();
  const [pulled, setPulled] = useState(false);
  return (
    <RefreshControl {...props} refreshing={pulled} tintColor={pageInk} colors={[pageInk]} progressBackgroundColor={colors.card}
      onRefresh={() => { if (mode === "local") { Alert.alert(localText.title, localText.limits); return; } setPulled(true); void Promise.all([sync(), bodyStore.refresh()]).finally(() => setPulled(false)); }} />
  );
}

/** The page icon on a tint of the page color. */
export function HueBadge({ size = 56 }: { size?: number }) {
  const page = useContext(PageContext);
  const Icon = TABS.find((one) => one.key === page)!.icon;
  const colors = useColors();
  const { ink: pageInk } = usePageColor();
  return (
    <View style={{ width: size, height: size, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: tint(pageInk, 20, colors.background) }}>
      <Icon color={pageInk} size={size * 0.45} />
    </View>
  );
}

/** What an empty page or list says, with the page icon so the page still feels like itself. */
export function Empty({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.empty, { borderColor: colors.border }]}>
      <HueBadge />
      <T weight="semibold" style={{ fontSize: 18, textAlign: "center" }}>{title}</T>
      {body ? <T muted style={{ fontSize: 14, textAlign: "center", maxWidth: 320 }}>{body}</T> : null}
      {children}
    </View>
  );
}

type ButtonTone = "primary" | "outline" | "ghost" | "destructive";

export function Button({ label, onPress, tone = "primary", icon: Icon, disabled, compact, wide, accessibilityLabel }: {
  label?: string; onPress: () => void; tone?: ButtonTone; icon?: LucideIcon; disabled?: boolean; compact?: boolean; wide?: boolean; accessibilityLabel?: string;
}) {
  const colors = useColors();
  const { hue } = usePageColor();
  const look = disabled ? disabledLook(tone, colors) : buttonLook(tone, colors, hue);
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      ripple={tone === "primary" && !disabled ? ON_COLOR_RIPPLE : undefined}
      feel={tone === "primary" ? "firm" : tone === "destructive" ? "warn" : "tap"}
      style={({ pressed }) => [styles.button, wide && styles.wide, compact && { paddingHorizontal: label ? 12 : 0, minWidth: 48 }, look, pressed && { opacity: 0.8 }]}
    >
      {Icon ? <Icon size={18} color={look.color} /> : null}
      {label ? <T weight="medium" style={{ color: look.color, fontSize: 15, flexShrink: 1, textAlign: "center" }}>{label}</T> : null}
    </Press>
  );
}

/** A disabled button in the Material 3 colors: the text at 38 percent and a filled button's container at 12 percent of the text color. */
function disabledLook(tone: ButtonTone, colors: Colors): ViewStyle & { color: string } {
  const container = tint(colors.foreground, 12, colors.background);
  const content = tint(colors.foreground, 38, colors.background);
  if (tone === "primary") return { backgroundColor: container, borderColor: container, color: content };
  return { backgroundColor: "transparent", borderColor: container, color: content };
}

function buttonLook(tone: ButtonTone, colors: Colors, hue: string): ViewStyle & { color: string } {
  switch (tone) {
    case "primary": return { backgroundColor: hue, borderColor: hue, color: colors.onPage };
    case "outline": return { backgroundColor: colors.control, borderColor: colors.controlBorder, color: colors.foreground };
    case "ghost": return { backgroundColor: "transparent", borderColor: "transparent", color: colors.foreground };
    case "destructive": return { backgroundColor: "transparent", borderColor: colors.controlBorder, color: colors.destructive };
  }
}

export function Pill({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "accent" | "warn" }) {
  const colors = useColors();
  const { hue } = usePageColor();
  const look = tone === "accent" ? { bg: hue, fg: colors.onPage } : tone === "warn" ? { bg: tint(colors.destructive, 12, colors.background), fg: colors.destructive } : { bg: colors.muted, fg: colors.mutedForeground };
  return (
    <View style={{ height: 24, borderRadius: 12, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: look.bg }}>
      <T weight="medium" style={{ fontSize: 12, color: look.fg }}>{children}</T>
    </View>
  );
}

/** A group name in its color, for the heading of a group list. */
export function GroupLabel({ color, children, count }: { color: string; children: ReactNode; count?: number }) {
  const colors = useColors();
  const text = ink(color, colors);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4, marginBottom: 8 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
      <T weight="semibold" style={{ color: text, flexShrink: 1 }}>{children}</T>
      {count ? <T weight="medium" style={{ color: text, opacity: 0.75, fontSize: 14 }}>{count}</T> : null}
    </View>
  );
}

/**
 * A list of one food group: a light panel of its color, with lines in its color between the rows. Give each row a
 * stable key: a row that leaves fades out and the rows below slide up, instead of jumping.
 */
export function GroupList({ color, children }: { color: string; children: ReactNode }) {
  const colors = useColors();
  const rows = Children.toArray(children);
  return (
    <Animated.View layout={LIST_MOTION} style={{ borderRadius: 16, overflow: "hidden", backgroundColor: tint(color, 11, colors.card) }}>
      {rows.map((row, index) => (
        <Animated.View key={isValidElement(row) ? row.key : index} layout={LIST_MOTION} entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)}
          style={index ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tint(color, 22, colors.card) } : undefined}>{row}</Animated.View>
      ))}
    </Animated.View>
  );
}

type ListItem = Readonly<{ key: string; color: string }> &
  ({ kind: "label"; label: string; count?: number } | { kind: "row"; node: ReactNode; first: boolean; last: boolean });

function listItems(groups: readonly ListGroup[]): ListItem[] {
  return groups.flatMap((group): ListItem[] => [
    { kind: "label", key: `${group.key}:`, color: group.color, label: group.label, count: group.count },
    ...group.rows.map((row, index): ListItem => ({ kind: "row", key: `${group.key}:${row.key}`, color: group.color, node: row.node, first: index === 0, last: index === group.rows.length - 1 })),
  ]);
}

function ListCell({ item }: { item: ListItem }) {
  const colors = useColors();
  if (item.kind === "label") return <View style={{ paddingTop: 16 }}><GroupLabel color={item.color} count={item.count}>{item.label}</GroupLabel></View>;
  const corner = 16;
  return (
    <View style={{
      overflow: "hidden", backgroundColor: tint(item.color, 11, colors.card),
      borderTopLeftRadius: item.first ? corner : 0, borderTopRightRadius: item.first ? corner : 0,
      borderBottomLeftRadius: item.last ? corner : 0, borderBottomRightRadius: item.last ? corner : 0,
      borderTopWidth: item.first ? 0 : StyleSheet.hairlineWidth, borderTopColor: tint(item.color, 22, colors.card),
    }}>{item.node}</View>
  );
}

/** How rows and groups move when a list changes. */
export const LIST_MOTION = LinearTransition.duration(200);

export function GroupDot({ groups, group, size = 10 }: { groups: readonly string[]; group: string; size?: number }) {
  const colors = useColors();
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: groupColor(colors, groups, group) }} />;
}

/** A plate ring: one circle split into the food groups of a dish, a week, or a list. Each group gets an arc as long as its share. */
export function PlateRing({ groups, sections, size = 32 }: { groups: readonly string[]; sections: readonly string[]; size?: number }) {
  const colors = useColors();
  if (!sections.length) return null;
  const parts = byGroup(groups, sections, (section) => section);
  const circumference = 2 * Math.PI * 14.5;
  let offset = 0;
  return (
    <Svg width={size} height={size} viewBox="0 0 36 36">
      <Circle r={14.5} cx={18} cy={18} fill="none" strokeWidth={6} stroke={colors.muted} />
      {parts.map(([group, items]) => {
        const length = (items.length / sections.length) * circumference;
        const arc = <Circle key={group} r={14.5} cx={18} cy={18} fill="none" strokeWidth={6} stroke={groupColor(colors, groups, group)} strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-offset} rotation={-90} origin="18, 18" />;
        offset += length;
        return arc;
      })}
    </Svg>
  );
}

/** How far down, or how fast, a drag on the sheet top must go for the release to close the sheet. */
const SHEET_CLOSE = { distance: 120, velocity: 900 };

/** iOS must finish dismissing a modal before it can open the next one through `onDismiss`. */
type SheetProps = { open: boolean; onClose: () => void; onDismiss?: () => void; title: string; description?: string; children: ReactNode; footer?: ReactNode };

export function Sheet({ presentation = "sheet", ...props }: SheetProps & { presentation?: "sheet" | "pane" }) {
  const scrollOffset = useRef(0);
  return presentation === "pane" ? (props.open ? <Pane {...props} scrollOffset={scrollOffset} /> : null) : <ModalSheet {...props} scrollOffset={scrollOffset} />;
}

export function Pane({ title, description, children, footer, onClose, scrollOffset }: Omit<SheetProps, "open" | "onClose"> & { onClose?: () => void; scrollOffset?: RefObject<number> }) {
  const colors = useColors();
  const text = useKitText();
  return <View style={{ flex: 1, backgroundColor: colors.card, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.border }}>
    <ScrollView keyboardShouldPersistTaps="handled" contentOffset={{ x: 0, y: scrollOffset?.current ?? 0 }} scrollEventThrottle={16}
      onScroll={(event) => { if (scrollOffset) scrollOffset.current = event.nativeEvent.contentOffset.y; }}
      contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 752, alignSelf: "center", width: "100%" }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ flex: 1, gap: 4 }}><T weight="semibold" style={{ fontSize: 22 }}>{title}</T>{description ? <T muted>{description}</T> : null}</View>
        {onClose ? <Button tone="ghost" icon={X} accessibilityLabel={text.close} onPress={onClose} /> : null}
      </View>
      {children}
    </ScrollView>
    {footer ? <View style={{ padding: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}>{footer}</View> : null}
  </View>;
}

function ModalSheet({ open, onClose, onDismiss, title, description, children, footer, scrollOffset }: SheetProps & { scrollOffset: RefObject<number> }) {
  const reducedMotion = useReducedMotion();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const layout = useWindowLayout();
  const text = useKitText();
  const scroll = useRef<ScrollViewInstance>(null);
  /** The keyboard makes the sheet shorter. Keep the focused field inside what is left. */
  const keepFocusedInView = (visible: number) => {
    const input = TextInput.State.currentlyFocusedInput();
    const inner = scroll.current?.getInnerViewRef();
    if (!input || !inner) return;
    input.measureLayout(inner, (_x, y, _width, fieldHeight) => {
      const top = scrollOffset.current;
      if (y + fieldHeight + 12 > top + visible) scroll.current?.scrollTo({ y: y + fieldHeight + 12 - visible });
      else if (y - 12 < top) scroll.current?.scrollTo({ y: Math.max(0, y - 12) });
    }, () => undefined);
  };
  const height = useSharedValue(800);
  const drop = useSharedValue(800);
  useEffect(() => {
    if (!open) return;
    drop.value = height.value;
    drop.value = withTiming(0, { duration: reducedMotion ? 200 : 260, reduceMotion: ReduceMotion.Never });
  }, [open, drop, height, reducedMotion]);
  const dismiss = useCallback(() => {
    drop.value = withTiming(height.value, { duration: 200, reduceMotion: ReduceMotion.Never }, (finished) => { if (finished) scheduleOnRN(onClose); });
  }, [drop, height, onClose]);
  const drag = usePanGesture({
    activeOffsetY: 8,
    failOffsetX: [-24, 24],
    onUpdate: (event) => { drop.value = Math.max(0, event.translationY); },
    onDeactivate: (event) => {
      if (!event.canceled && (event.translationY > SHEET_CLOSE.distance || event.velocityY > SHEET_CLOSE.velocity)) {
        scheduleOnRN(haptic, "tap");
        scheduleOnRN(dismiss);
      }
      else drop.value = withSpring(0, { damping: 20, stiffness: 240 });
    },
  });
  const follow = useAnimatedStyle(() => reducedMotion ? { opacity: 1 - Math.min(drop.value / height.value, 1) } : { transform: [{ translateY: drop.value }] });
  const dim = useAnimatedStyle(() => ({ opacity: 1 - Math.min(drop.value / height.value, 1) }));
  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={dismiss} onDismiss={onDismiss}
      supportedOrientations={["portrait", "portrait-upside-down", "landscape-left", "landscape-right"]}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <KeyboardAvoidingView behavior="padding"
          style={{ flex: 1, justifyContent: "flex-end", paddingTop: insets.top + 12 }}>
          <Animated.View style={[StyleSheet.absoluteFill, dim]}>
            <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }} onPress={dismiss} accessibilityLabel={text.close} />
          </Animated.View>
          <Animated.View onLayout={(event) => { height.value = event.nativeEvent.layout.height; }}
            style={[styles.sheet, {
              backgroundColor: colors.card, borderColor: colors.border, width: layout.sheetWidth, height: layout.usableWidth < 360 ? "100%" : undefined,
              alignSelf: "center", marginLeft: insets.left, marginRight: insets.right,
              marginBottom: layout.sheetGap ? insets.bottom + layout.sheetGap : 0,
              borderRadius: layout.sheetGap ? 24 : undefined,
              paddingBottom: layout.sheetGap ? 16 : insets.bottom + 16,
            }, follow]}>
            <GestureDetector gesture={drag}>
              <View style={{ paddingTop: 10 }}>
                <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.controlBorder, marginBottom: 12 }} />
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                  <View style={{ flex: 1 }}>
                    <T weight="semibold" style={{ fontSize: 20 }}>{title}</T>
                    {description ? <T muted textBreakStrategy="simple" style={{ fontSize: 14, marginTop: 4 }}>{description}</T> : null}
                  </View>
                  <Button tone="ghost" compact icon={X} onPress={dismiss} accessibilityLabel={text.close} />
                </View>
              </View>
            </GestureDetector>
            <View style={{ flexShrink: 1, flexGrow: layout.usableWidth < 360 ? 1 : 0 }}>
              <ScrollView ref={scroll} onLayout={(event) => keepFocusedInView(event.nativeEvent.layout.height)} contentOffset={{ x: 0, y: scrollOffset.current }} scrollEventThrottle={16} onScroll={(event) => { scrollOffset.current = event.nativeEvent.contentOffset.y; }} contentContainerStyle={{ gap: 12, paddingTop: 12, paddingBottom: footer ? 28 : 12 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
              {footer ? (
                <Svg pointerEvents="none" width="100%" height={SHEET_FADE} style={styles.fade}>
                  <Defs><LinearGradient id="sheetFade" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={colors.card} stopOpacity={0} /><Stop offset="1" stopColor={colors.card} stopOpacity={1} /></LinearGradient></Defs>
                  <Rect width="100%" height={SHEET_FADE} fill="url(#sheetFade)" />
                </Svg>
              ) : null}
            </View>
            {footer ? <View style={[styles.sheetFooter, { borderTopColor: colors.border }]}>{footer}</View> : null}
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

export function Stepper({ value, onValue, min = 1, max = 100, label, unit }: { value: number; onValue: (value: number) => void; min?: number; max?: number; label: string; unit?: string }) {
  const colors = useColors();
  const text = useKitText();
  const step = (next: number, disabled: boolean, sign: string, a11y: string) => (
    <Press accessibilityRole="button" accessibilityLabel={a11y} disabled={disabled} onPress={() => onValue(next)} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.4 : 1 }}>
      <T style={{ fontSize: 20 }}>{sign}</T>
    </Press>
  );
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", borderRadius: 24, borderWidth: 1, borderColor: colors.controlBorder, backgroundColor: colors.control }}>
      {step(Math.max(min, value - 1), value <= min, "−", text.fewer(label))}
      <T weight="semibold" style={{ minWidth: 36, textAlign: "center" }}>{value}{unit ? <T muted> {unit}</T> : null}</T>
      {step(Math.min(max, value + 1), value >= max, "+", text.more(label))}
    </View>
  );
}

/** A text field in the web control style. */
export function Field({ style, ...props }: TextInputProps) {
  const colors = useColors();
  return <TextInput placeholderTextColor={colors.mutedForeground} {...props} style={[styles.field, { borderColor: colors.controlBorder, backgroundColor: colors.control, color: colors.foreground }, style]} />;
}

export function SearchField({ value, onValue, label }: { value: string; onValue: (value: string) => void; label: string }) {
  const colors = useColors();
  const text = useKitText();
  return (
    <View style={[styles.field, { flexDirection: "row", alignItems: "center", gap: 8, borderColor: colors.controlBorder, backgroundColor: colors.control, paddingRight: 4 }]}>
      <Search size={18} color={colors.mutedForeground} />
      <TextInput value={value} onChangeText={onValue} placeholder={label} accessibilityLabel={label} placeholderTextColor={colors.mutedForeground} style={{ flex: 1, color: colors.foreground, fontFamily: FONT.regular, fontSize: 16 }} />
      {value ? <Button tone="ghost" compact icon={X} onPress={() => onValue("")} accessibilityLabel={text.clearSearch} /> : null}
    </View>
  );
}

const DATE_FORMATS = Object.fromEntries((["en", "de"] as const).map((language) => [language, {
  weekday: new Intl.DateTimeFormat(LOCALES[language], { weekday: "short", timeZone: "UTC" }),
  weekdayLong: new Intl.DateTimeFormat(LOCALES[language], { weekday: "long", timeZone: "UTC" }),
  dayMonth: new Intl.DateTimeFormat(LOCALES[language], { day: "numeric", month: "short", timeZone: "UTC" })
}])) as Record<KitchenLanguage, Record<"weekday" | "weekdayLong" | "dayMonth", Intl.DateTimeFormat>>;

export function dayParts(day: string, language: KitchenLanguage) {
  const date = new Date(`${day}T00:00:00Z`);
  const format = DATE_FORMATS[language];
  return { weekday: format.weekday.format(date), weekdayLong: format.weekdayLong.format(date), number: date.getUTCDate(), dayMonth: format.dayMonth.format(date) };
}

export function weekRange(start: string, language: KitchenLanguage): string {
  return TEXT[language].range(dayParts(start, language).dayMonth, dayParts(addDays(start, 6), language).dayMonth);
}

export function weekLabel(start: string, today: string, language: KitchenLanguage): string {
  const text = TEXT[language];
  const thisWeek = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  if (start === thisWeek) return text.thisWeek;
  if (start === addDays(thisWeek, 7)) return text.nextWeek;
  if (start === addDays(thisWeek, -7)) return text.lastWeek;
  return weekRange(start, language);
}

export function useByLabel(useBy: string, today: string, language: KitchenLanguage): { text: string; urgent: boolean } {
  const text = TEXT[language];
  const parts = dayParts(useBy, language);
  const status = useByStatus(useBy, today);
  if (status === "past") return { text: text.pastUseBy(parts.dayMonth), urgent: true };
  if (status === "today") return { text: text.useToday, urgent: true };
  if (status === "tomorrow") return { text: text.useTomorrow, urgent: true };
  return { text: text.useBy(`${parts.weekday} ${parts.dayMonth}`), urgent: false };
}

/** The name to show for a group. Kitchens name their own groups, so only the fallback group is translated. */
export function groupLabel(group: string, language: KitchenLanguage): string {
  return group === UNSORTED_SECTION ? TEXT[language].other : group;
}

/** Items in the kitchen's group order, keyed by group. */
export function byGroup<T>(groups: readonly string[], items: readonly T[], groupOf: (item: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(groupOf(item), [...(map.get(groupOf(item)) ?? []), item]);
  const order = byGroupOrder(groups);
  return [...map].sort(([a], [b]) => order(a, b));
}

/** The group that most of a dish's ingredients belong to, which tints its tile. */
export function mainGroup(groups: readonly string[], sections: readonly string[]): string | undefined {
  return byGroup(groups, sections, (section) => section).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];
}

const styles = StyleSheet.create({
  page: { paddingTop: 8, gap: 16 },
  header: { flexDirection: "row", alignItems: "center", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  title: { fontSize: 32, letterSpacing: -0.6 },
  empty: { alignItems: "center", gap: 12, borderWidth: 1, borderStyle: "dashed", borderRadius: 16, paddingHorizontal: 24, paddingVertical: 40 },
  wide: { flexGrow: 1, minHeight: 52 },
  button: { minHeight: 48, minWidth: 48, paddingVertical: 10, maxWidth: "100%", paddingHorizontal: 16, borderRadius: RADIUS, borderWidth: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  sheet: { maxHeight: "100%", flexShrink: 1, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16 },
  sheetFooter: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end", marginHorizontal: -16, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  back: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", minHeight: 48, marginLeft: -6, marginBottom: -8 },
  field: { minHeight: 48, borderWidth: 1, borderRadius: RADIUS, paddingHorizontal: 12, fontFamily: FONT.regular, fontSize: 16 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  floating: { position: "absolute", left: 16, right: 16, bottom: 16, alignItems: "flex-end", gap: 12 },
  fab: { minHeight: 56, paddingVertical: 12, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, borderRadius: 16, elevation: 6, shadowColor: "#000000", shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } },
  toolbar: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12 },
  toolbarButton: { flexGrow: 1, flexBasis: "auto", minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: RADIUS, borderWidth: 1 },
  stepNav: { minHeight: 48, gap: 8, flexDirection: "row", borderRadius: RADIUS, borderWidth: 1, overflow: "hidden" },
  step: { width: 48, alignItems: "center", justifyContent: "center" },
  snackbar: { alignSelf: "stretch", minHeight: 48, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingLeft: 14, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, elevation: 4, shadowColor: "#000000", shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  snackAction: { minHeight: 48, minWidth: 64, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 }
});
