import { favicons } from "../../../platform/ui/favicons.js";
import { scrollBehavior } from "../../../platform/ui/lib/scroll-motion.js";
import { Link, useHydrated, useRouter, useRouterState } from "@tanstack/react-router";
import { BookOpenIcon, CalendarDaysIcon, CheckIcon, ChevronDownIcon, LanguagesIcon, LayoutGridIcon, LeafIcon, PlusIcon, RefrigeratorIcon, SearchIcon, ShoppingBasketIcon, XIcon } from "lucide-react";
import { createContext, type CSSProperties, type ReactElement, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "../../../platform/ui/components/ui/alert-dialog.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../platform/ui/components/ui/dialog.js";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "../../../platform/ui/components/ui/drawer.js";
import { Input } from "../../../platform/ui/components/ui/input.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../platform/ui/components/ui/dropdown-menu.js";
import { useIsMobile } from "../../../platform/ui/components/ui/use-mobile.js";
import { toast } from "../../../platform/ui/components/ui/toast.js";
import { safeErrorMessage } from "../../../platform/ui/lib/error-message.js";
import { cn } from "../../../platform/ui/lib/utils.js";
import type { KitchenAction } from "../actions.js";
import { addDays, byGroupOrder, type Kitchen, type KitchenError, UNSORTED_SECTION } from "../domain.js";
import { runKitchenAction } from "../server-functions.js";
import { KITCHEN_LANGUAGES, type KitchenLanguage, LANGUAGE_NAMES, LOCALES, useLanguage, useSetLanguage, useText } from "./language.js";
import { kitchenToast } from "./action-toast.js";

export type Frame = Readonly<{ kitchen: Kitchen; kitchens: readonly Kitchen[]; isAdmin: boolean; today: string }>;

const TABS = [
  { key: "week", icon: CalendarDaysIcon, path: "" },
  { key: "shopping", icon: ShoppingBasketIcon, path: "/shopping" },
  { key: "recipes", icon: BookOpenIcon, path: "/recipes" },
  { key: "home", icon: RefrigeratorIcon, path: "/home" },
  { key: "ingredients", icon: LeafIcon, path: "/ingredients" }
] as const;

type Tab = (typeof TABS)[number];

/** The produce color of a page, as CSS properties that its tab, title badge, buttons, and sheets read. */
function hueStyle(tab: Tab): CSSProperties {
  return { "--kitchen-hue": `var(--kitchen-${tab.key})`, "--kitchen-hue-ink": `var(--kitchen-${tab.key}-ink)` } as CSSProperties;
}

/** The open page. Sheets render outside the page, so they read its color from here. */
const OpenTab = createContext<Tab>(TABS[0]);

/** A food color mixed into the card surface, for tinted tiles and labels. */
export function tint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, var(--card))`;
}

/** A list of one food group: a light panel of its color, with lines in its color. */
export function groupListStyle(color: string): CSSProperties {
  return { background: tint(color, 11), "--row-line": `color-mix(in srgb, ${color} 22%, transparent)` } as CSSProperties;
}

export const GROUP_LIST = "divide-y divide-(--row-line) overflow-hidden rounded-2xl";

/** A food color moved toward the text color, so small text in it stays readable in both themes. */
export function ink(color: string): string {
  return `color-mix(in srgb, ${color} 72%, var(--foreground))`;
}

/** Loads the data of every tab into memory, so a tab switch needs no request. */
function preloadTabs(router: ReturnType<typeof useRouter>, kitchenId: string) {
  for (const tab of TABS) void router.preloadRoute({ to: `/kitchen/${kitchenId}${tab.path}` }).catch(() => undefined);
}

type KitchenErrorCode = KitchenError["code"];

const en = {
  tabs: { week: ["Week", "Week"], shopping: ["Shopping list", "Shop"], recipes: ["Recipes", "Recipes"], home: ["At home", "At home"], ingredients: ["Ingredients", "Ingredients"] },
  pages: "Kitchen pages",
  manage: "Manage kitchens",
  allMine: "All my kitchens",
  noMembers: "No members yet",
  language: "Language",
  undo: "Undo",
  failed: "That did not work",
  refreshFailed: "Saved, but the page could not refresh",
  errorFallback: "Check the connection, then try again.",
  errors: {
    not_found: "This is no longer in the kitchen. Reload the page, then try again.",
    forbidden: "You cannot make this change.",
    invalid: "Check what you entered, then try again.",
    conflict: "This clashes with something already in the kitchen. Check it, then try again."
  } satisfies Record<KitchenErrorCode, string>,
  retry: "Try again",
  close: "Close",
  saving: "Saving…",
  cancel: "Cancel",
  fewer: (label: string) => `Fewer ${label.toLowerCase()}`,
  more: (label: string) => `More ${label.toLowerCase()}`,
  thisWeek: "This week",
  nextWeek: "Next week",
  lastWeek: "Last week",
  range: (from: string, to: string) => `${from} to ${to}`,
  pastUseBy: (day: string) => `Past use-by (${day})`,
  useToday: "Use today",
  useTomorrow: "Use by tomorrow",
  useBy: (day: string) => `Use by ${day}`,
  other: "Other",
  foodGroups: "Food groups",
  clearSearch: "Clear search"
};
type KitText = typeof en;
const TEXT: Record<KitchenLanguage, KitText> = {
  en,
  de: {
    tabs: { week: ["Woche", "Woche"], shopping: ["Einkaufsliste", "Einkauf"], recipes: ["Rezepte", "Rezepte"], home: ["Vorrat", "Vorrat"], ingredients: ["Zutaten", "Zutaten"] },
    pages: "Küchenseiten",
    manage: "Küchen verwalten",
    allMine: "Alle meine Küchen",
    noMembers: "Noch keine Mitglieder",
    language: "Sprache",
    undo: "Rückgängig",
    failed: "Das hat nicht funktioniert",
    refreshFailed: "Gespeichert, aber die Seite konnte nicht aktualisiert werden",
    errorFallback: "Prüfe die Verbindung und versuche es dann erneut.",
    errors: {
      not_found: "Das gibt es in der Küche nicht mehr. Lade die Seite neu und versuche es dann erneut.",
      forbidden: "Diese Änderung kannst du nicht machen.",
      invalid: "Prüfe deine Eingabe und versuche es dann erneut.",
      conflict: "Das passt nicht zu dem, was schon in der Küche ist. Prüfe es und versuche es dann erneut."
    },
    retry: "Erneut versuchen",
    close: "Schließen",
    saving: "Wird gespeichert…",
    cancel: "Abbrechen",
    fewer: (label: string) => `Weniger ${label}`,
    more: (label: string) => `Mehr ${label}`,
    thisWeek: "Diese Woche",
    nextWeek: "Nächste Woche",
    lastWeek: "Letzte Woche",
    range: (from: string, to: string) => `${from} bis ${to}`,
    pastUseBy: (day: string) => `Abgelaufen (${day})`,
    useToday: "Heute verbrauchen",
    useTomorrow: "Bis morgen verbrauchen",
    useBy: (day: string) => `Verbrauchen bis ${day}`,
    other: "Sonstiges",
    foodGroups: "Lebensmittelgruppen",
    clearSearch: "Suche löschen"
  }
};

/**
 * The part of every kitchen page that stays on screen while you switch pages: the shell, the kitchen
 * switcher, and the page tabs. It loads the data of every tab when it opens, so a switch shows data that
 * is already in memory and refreshes it in the background.
 */
export function KitchenLayout({ frame, children }: { frame: Frame; children: ReactNode }) {
  const language = useLanguage();
  const text = TEXT[language];
  const pending = useRouterState({ select: (state) => state.status === "pending" });
  // The server render is always pending, so the line shows only after hydration.
  const loading = useHydrated() && pending;
  const router = useRouter();
  const base = `/kitchen/${frame.kitchen.id}`;
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const open = TABS.slice(1).find((tab) => pathname.startsWith(`${base}${tab.path}`)) ?? TABS[0];
  useEffect(() => preloadTabs(router, frame.kitchen.id), [router, frame.kitchen.id]);
  return (
    <>
      <AppShell product="Kitchen" icon={favicons.kitchen} />
      <div aria-hidden style={hueStyle(open)} className={cn("kitchen-progress fixed inset-x-0 top-0 z-50 h-0.5", loading && "kitchen-progress--on")} />
      <main id="main" lang={language} style={hueStyle(open)} className="tools-page kitchen-page kitchen-hue pb-28 md:pb-12">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <KitchenSwitcher frame={frame} />
          <div className="flex min-w-0 max-w-full items-center gap-2">
            <nav aria-label={text.pages} className="hidden min-w-0 md:block">
              {/* Labels stay visible on tablets; the row scrolls sideways instead of hiding them behind hover titles. */}
              <ul className="flex gap-1 overflow-x-auto [scrollbar-width:none]">
              {TABS.map((tab) => (
                <li key={tab.path}>
                  <Link
                    to={`${base}${tab.path}`}
                    activeOptions={{ exact: tab.path === "" }}
                    preload="intent"
                    style={hueStyle(tab)}
                    className="inline-flex h-9 items-center gap-1.5 px-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-[current=page]:text-foreground aria-[current=page]:shadow-[inset_0_-3px_0_var(--kitchen-hue-ink)] lg:px-2.5"
                  >
                    <tab.icon className="size-4 text-(--kitchen-hue-ink)" aria-hidden />
                    <span className="whitespace-nowrap">{text.tabs[tab.key][0]}</span>
                  </Link>
                </li>
              ))}
              </ul>
            </nav>
            <LanguageMenu />
          </div>
        </div>
        <OpenTab.Provider value={open}>{children}</OpenTab.Provider>
      </main>
      <nav aria-label={text.pages} lang={language} data-bottom-tab-bar className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        <ul className="grid grid-cols-5">
          {TABS.map((tab) => (
            <li key={tab.path}>
              <Link
                to={`${base}${tab.path}`}
                activeOptions={{ exact: tab.path === "" }}
                preload="intent"
                style={hueStyle(tab)}
                className="group flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground aria-[current=page]:text-foreground"
              >
                <span className="grid h-7 w-12 place-items-center rounded-full text-(--kitchen-hue-ink) transition-colors group-aria-[current=page]:bg-[color-mix(in_srgb,var(--kitchen-hue-ink)_18%,transparent)]">
                  <tab.icon className="size-[1.15rem]" aria-hidden />
                </span>
                {text.tabs[tab.key][1]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

/** The page icon on a tint of the page color. */
function HueBadge({ className }: { className?: string }) {
  const Icon = useContext(OpenTab).icon;
  return (
    <span aria-hidden className={cn("grid shrink-0 place-items-center rounded-2xl text-(--kitchen-hue-ink)", className)} style={{ background: "color-mix(in srgb, var(--kitchen-hue-ink) 20%, transparent)" }}>
      <Icon className="size-[45%]" />
    </span>
  );
}

/** The title row of one kitchen page. */
export function KitchenPage({ title, facts, actions, back, children }: { title: ReactNode; facts?: ReactNode; actions?: ReactNode; back?: ReactNode; children: ReactNode }) {
  return (
    <>
      {back ? <div className="-mt-2 mb-1">{back}</div> : null}
      <header className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="font-kitchen font-semibold tracking-tight text-[1.75rem] leading-[1.1] wrap-anywhere sm:text-[2rem]">{title}</h1>
          {facts ? <p className="mt-1.5 text-sm text-muted-foreground">{facts}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </>
  );
}

/** What an empty page or list says, with the page icon so the page still feels like itself. */
export function KitchenEmpty({ title, body, children }: { title: ReactNode; body?: ReactNode; children?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 rounded-2xl border border-dashed border-[color:var(--surface-border)] px-6 py-10 text-center">
      <HueBadge className="size-14" />
      <div>
        <p className="font-kitchen font-semibold tracking-tight text-lg leading-tight">{title}</p>
        {body ? <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">{body}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** Shown inside the kitchen layout only when a page takes longer than {@link KITCHEN_PAGE_ROUTE}'s pendingMs. */
function KitchenPagePending() {
  return (
    <div aria-busy="true" className="grid gap-3">
      <div className="h-10 w-48 rounded-lg bg-muted" />
      <div className="h-4 w-64 rounded bg-muted/70" />
      {Array.from({ length: 4 }, (_, index) => <div key={index} className="h-20 rounded-xl bg-muted/50" />)}
    </div>
  );
}

/**
 * Route options for every page inside a kitchen. The old page stays until the new one is ready, and a
 * placeholder appears only after a slow wait. Page data stays fresh for 15 seconds, so a tab that was just
 * preloaded opens without a second request. Every change invalidates it at once.
 */
export const KITCHEN_PAGE_ROUTE = { pendingMs: 800, pendingMinMs: 300, pendingComponent: KitchenPagePending, staleTime: 15_000 } as const;

/** Switches the Kitchen pages between English and German. */
export function LanguageMenu() {
  const language = useLanguage();
  const setLanguage = useSetLanguage();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={TEXT[language].language} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted-foreground md:h-9 md:px-2.5 outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        <LanguagesIcon className="size-4" aria-hidden />
        {language.toUpperCase()}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        {KITCHEN_LANGUAGES.map((option) => (
          <DropdownMenuItem key={option} lang={option} onClick={() => void setLanguage(option)}>
            <CheckIcon aria-hidden className={cn("size-4", option !== language && "invisible")} />
            {LANGUAGE_NAMES[option]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function KitchenSwitcher({ frame }: { frame: Frame }) {
  const text = useText(TEXT);
  const language = useLanguage();
  const others = frame.kitchens.filter((kitchen) => kitchen.id !== frame.kitchen.id);
  const label = (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted font-kitchen font-semibold tracking-tight text-base text-foreground" aria-hidden>
        {frame.kitchen.name.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 text-left">
        <span className="block truncate text-sm font-semibold">{frame.kitchen.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{memberLine(frame.kitchen, language)}</span>
      </span>
    </span>
  );
  if (!others.length && !frame.isAdmin) return label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="-mx-2 flex min-w-0 items-center gap-2 rounded-xl px-2 py-1 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50">
        {label}
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-60">
        {others.map((kitchen) => (
          <DropdownMenuItem key={kitchen.id} render={<Link to="/kitchen/$kitchenId" params={{ kitchenId: kitchen.id }} />}>
            <span className="min-w-0">
              <span className="block truncate">{kitchen.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{memberLine(kitchen, language)}</span>
            </span>
          </DropdownMenuItem>
        ))}
        {others.length ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem render={<Link to="/kitchen" search={{ all: true }} />}>
          <LayoutGridIcon aria-hidden />
          {frame.isAdmin ? text.manage : text.allMine}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function memberLine(kitchen: Kitchen, language: KitchenLanguage): string {
  if (!kitchen.members.length) return TEXT[language].noMembers;
  return kitchen.members.map((member) => member.email.split("@")[0]).join(", ");
}

/** Runs one kitchen change, reloads the page data, and reports a failure in a toast. */
/** The signed-in person, the language, and the kitchen frame do not change with a kitchen action. */
const UNCHANGED_BY_ACTIONS = new Set<string>(["__root__", "/kitchen", "/kitchen/$kitchenId"]);

export function useKitchenAction(kitchenId: string) {
  const router = useRouter();
  const language = useLanguage();
  const text = TEXT[language];
  const [pending, setPending] = useState(false);
  const retryToast = useRef<string | undefined>(undefined);
  async function refresh() {
    try {
      await router.invalidate({ filter: (match) => !UNCHANGED_BY_ACTIONS.has(match.routeId) });
      preloadTabs(router, kitchenId);
    } catch (error) {
      kitchenToast({ title: text.refreshFailed, description: messageOf(error, language), type: "error", actionProps: { children: text.retry, onClick: () => void refresh() } });
    }
  }
  async function run(action: KitchenAction, done?: { title: string; undo?: KitchenAction }): Promise<{ id?: string } | undefined> {
    if (retryToast.current) {
      toast.close(retryToast.current);
      retryToast.current = undefined;
    }
    setPending(true);
    try {
      const result = await runKitchenAction({ data: { kitchenId, action } });
      await refresh();
      if (done) {
        const undo = done.undo;
        kitchenToast({
          title: done.title,
          type: "success",
          actionProps: undo ? { children: text.undo, onClick: () => void run(undo) } : undefined
        });
      }
      return result;
    } catch (error) {
      retryToast.current = kitchenToast({ title: text.failed, description: messageOf(error, language), type: "error", actionProps: { children: text.retry, onClick: () => void run(action, done) } });
      return undefined;
    } finally {
      setPending(false);
    }
  }
  return { run, pending };
}

/** The language the server writes its own error sentences in. */
const SERVER_LANGUAGE: KitchenLanguage = "en";

/** The code of a kitchen error. Other errors, such as database errors, can carry a `code` that is not one of these. */
function kitchenErrorCode(error: unknown): KitchenErrorCode | undefined {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && Object.hasOwn(en.errors, code) ? code as KitchenErrorCode : undefined;
}

/**
 * The message for a failed change in the reader's language. English readers see the server's own sentence
 * when it is readable. Other readers see the message for the error's code, because the server writes in
 * English. Without a known code, both see the connection hint.
 */
export function messageOf(error: unknown, language: KitchenLanguage): string {
  const text = TEXT[language];
  const code = kitchenErrorCode(error);
  const fallback = code ? text.errors[code] : text.errorFallback;
  return language === SERVER_LANGUAGE ? safeErrorMessage(error, fallback) : fallback;
}

/** A form surface: a bottom sheet on phones, where thumbs reach it, and a dialog on larger screens. */
export function KitchenSheet({ open, onOpenChange, title, description, children, footer, view }: {
  open: boolean;
  /** A new view starts scrolled to the top. */
  view?: string;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const text = useText(TEXT);
  const mobile = useIsMobile();
  const hue = hueStyle(useContext(OpenTab));
  const keyboard = useKeyboard(open && mobile);
  if (mobile) {
    // With the keyboard open, the sheet sits on top of it and fits the visible area, like a native sheet.
    // While a search has the focus, the footer steps aside so the results get the room.
    const searching = keyboard.open && typeof document !== "undefined" && document.activeElement?.closest("[data-kitchen-search]") !== null;
    return (
      <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
        <DrawerContent style={keyboard.open ? { ...hue, marginBottom: keyboard.inset, maxHeight: keyboard.height - 8 } : hue} className="kitchen-hue max-h-[92dvh]">
          <DrawerHeader className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 border-b border-[color:var(--surface-border)] pb-3 text-left group-data-[swipe-axis=y]/drawer-popup:text-left">
            <DrawerTitle className="min-w-0 font-kitchen font-semibold tracking-tight text-xl wrap-anywhere">{title}</DrawerTitle>
            <DrawerClose render={<Button variant="ghost" size="icon" className="-mt-1.5 -mr-2 size-11 text-muted-foreground" aria-label={text.close} />}><XIcon className="size-5" aria-hidden /></DrawerClose>
            {description ? <DrawerDescription className="col-span-2">{description}</DrawerDescription> : null}
          </DrawerHeader>
          <div key={view} className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-2">{children}</div>
          {footer && !searching ? <DrawerFooter className="border-t border-[color:var(--surface-border)] pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</DrawerFooter> : null}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent style={hue} className="kitchen-hue max-h-[88dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-kitchen font-semibold tracking-tight text-xl wrap-anywhere">{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div key={view} className="-mx-1 min-h-0 overflow-y-auto px-1">{children}</div>
        {footer ? <DialogFooter>{footer}</DialogFooter> : <span />}
      </DialogContent>
    </Dialog>
  );
}

/** The main button of a sheet. While something is missing, the button stays off and says next to it what is missing. */
export function SheetAction({ missing, pending, onClick, children }: { missing?: string; pending: boolean; onClick: () => void; children: ReactNode }) {
  const text = useText(TEXT);
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-3 gap-y-1">
      {missing ? <p className="min-w-0 text-right text-xs text-muted-foreground" aria-live="polite">{missing}</p> : null}
      <Button size="lg" className="px-5" disabled={missing !== undefined || pending} onClick={onClick}>{pending ? text.saving : children}</Button>
    </div>
  );
}

export function KitchenConfirm({ trigger, message, confirm, onConfirm }: { trigger: ReactElement; message: string; confirm: string; onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  const text = useText(TEXT);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={trigger} />
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{message}</AlertDialogTitle></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{text.cancel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { setOpen(false); onConfirm(); }}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** How much of the screen the on-screen keyboard covers, from the visual viewport. */
function useKeyboard(active: boolean): { open: boolean; inset: number; height: number } {
  const [state, setState] = useState({ open: false, inset: 0, height: 0 });
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      setState({ open: inset > 80, inset, height: viewport.height });
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      setState({ open: false, inset: 0, height: 0 });
    };
  }, [active]);
  return state;
}

/**
 * A search field with its results, that works like search on iOS and Android. On a phone the field stays
 * at the top while you scroll, and tapping it moves it to the top so the results show above the keyboard.
 * `inSheet` places it at the top of a sheet instead of under the page header.
 */
/**
 * With `add`, the field also creates what was typed. Typing still searches. The plus shows once typing stops,
 * so a name like "Apple" can be added even when "Apple pie" matches. Leave `add` out when the name exists.
 */
export function SearchField({ value, onValue, label, inSheet = false, add, children }: { value: string; onValue: (value: string) => void; label: string; inSheet?: boolean; add?: { label: string; run: () => void }; children: ReactNode }) {
  const text = useText(TEXT);
  const mobile = useIsMobile();
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(false);
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leave.current), []);
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const pause = setTimeout(() => setSettled(value), 500);
    return () => clearTimeout(pause);
  }, [value]);
  const adding = add && value.trim() && settled === value ? add : undefined;
  // The keyboard opens after the focus, so the field moves up once it is there.
  const lift = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(lift.current), []);
  // Only lift the field if it is still focused and sits low on the screen, where the keyboard would cover it.
  const toTop = () => {
    clearTimeout(lift.current);
    lift.current = setTimeout(() => {
      const node = field.current;
      if (!node || !node.contains(document.activeElement)) return;
      if (node.getBoundingClientRect().top < window.innerHeight * 0.35) return;
      node.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    }, 300);
  };
  return (
    <div data-kitchen-search className="grid grid-cols-1 gap-3">
      <div ref={field} className={cn("relative z-10 max-md:sticky max-md:-mx-3 max-md:px-3 max-md:py-2",
        inSheet ? "max-md:top-0 max-md:bg-popover" : "max-md:top-13 max-md:scroll-mt-13 max-md:bg-background/95 max-md:backdrop-blur")}>
        <SearchIcon className={cn("pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted-foreground", "left-3 max-md:left-6")} aria-hidden />
        <Input ref={input} type="search" enterKeyHint="search" autoComplete="off" className={cn("h-10 pl-9 [&::-webkit-search-cancel-button]:hidden", adding ? "pr-20" : "pr-10")} placeholder={label} aria-label={label} value={value}
          onChange={(event) => onValue(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") input.current?.blur(); }}
          onFocus={() => { clearTimeout(leave.current); setActive(true); if (mobile) toTop(); }}
          // A tap on a result blurs the field first. The room stays a moment so the tap lands where it was aimed.
          onBlur={() => { clearTimeout(lift.current); leave.current = setTimeout(() => setActive(false), 400); }} />
        {value ? (
          <button type="button" aria-label={text.clearSearch} onClick={() => { onValue(""); input.current?.focus(); }}
            className={cn("absolute top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground", adding ? "right-10 max-md:right-13" : "right-1 max-md:right-4")}>
            <XIcon className="size-4" aria-hidden />
          </button>
        ) : null}
        {adding ? (
          <button type="button" aria-label={adding.label} onClick={adding.run}
            className="absolute top-1/2 right-1 grid size-8 -translate-y-1/2 place-items-center rounded-full bg-primary text-primary-foreground hover:brightness-110 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-md:right-4">
            <PlusIcon className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {/* Room below the results, so the field can reach the top even when few results match. */}
      <div className={cn(mobile && active && (inSheet ? "min-h-[70dvh]" : "min-h-[100dvh]"))}>{children}</div>
    </div>
  );
}

/** A number control with large minus and plus targets, for servings at the stove. */
export function Stepper({ value, onValue, min = 1, max = 100, label, unit }: { value: number; onValue: (value: number) => void; min?: number; max?: number; label: string; unit?: string }) {
  const text = useText(TEXT);
  return (
    <div className="inline-flex items-center rounded-full border border-control-border bg-control" role="group" aria-label={label}>
      <button type="button" className="grid size-11 place-items-center rounded-full text-lg hover:bg-control-hover disabled:opacity-40 md:size-10" onClick={() => onValue(Math.max(min, value - 1))} disabled={value <= min} aria-label={text.fewer(label)}>−</button>
      <output className="min-w-9 px-1 text-center text-sm font-semibold tabular-nums" aria-live="polite">{value}{unit ? <span className="font-normal text-muted-foreground"> {unit}</span> : null}</output>
      <button type="button" className="grid size-11 place-items-center rounded-full text-lg hover:bg-control-hover disabled:opacity-40 md:size-10" onClick={() => onValue(Math.min(max, value + 1))} disabled={value >= max} aria-label={text.more(label)}>+</button>
    </div>
  );
}

const DATE_FORMATS = Object.fromEntries(KITCHEN_LANGUAGES.map((language) => [language, {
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
  const days = Math.round((Date.parse(`${useBy}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days < 0) return { text: text.pastUseBy(parts.dayMonth), urgent: true };
  if (days === 0) return { text: text.useToday, urgent: true };
  if (days === 1) return { text: text.useTomorrow, urgent: true };
  return { text: text.useBy(`${parts.weekday} ${parts.dayMonth}`), urgent: false };
}

/** The name to show for a group. Kitchens name their own groups, so only the fallback group is translated. */
export function groupLabel(group: string, language: KitchenLanguage): string {
  return group === UNSORTED_SECTION ? TEXT[language].other : group;
}

export function Pill({ children, tone = "muted", className }: { children: ReactNode; tone?: "muted" | "accent" | "warn"; className?: string }) {
  return (
    <span className={cn(
      "inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium",
      tone === "accent" && "bg-primary text-primary-foreground",
      tone === "warn" && "bg-destructive/10 text-destructive",
      tone === "muted" && "bg-muted text-muted-foreground",
      className
    )}>{children}</span>
  );
}

/** The color of an ingredient group. Its place in the kitchen's group order picks one of eight hues. */
export function groupColor(groups: readonly string[], group: string): string {
  if (group === UNSORTED_SECTION) return "var(--muted-foreground)";
  let index = groups.indexOf(group);
  if (index === -1) index = [...group].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
  return `var(--kitchen-group-${index % 8})`;
}

/** A group name in its color, for the heading of a group list. */
export function GroupLabel({ color, children, count }: { color: string; children: ReactNode; count?: number }) {
  return (
    <span className="inline-flex max-w-full items-center gap-2 px-1" style={{ color: ink(color) }}>
      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
      <span className="min-w-0 truncate">{children}</span>
      {count ? <span className="text-sm font-medium tabular-nums opacity-75">{count}</span> : null}
    </span>
  );
}

/** The group that most of a dish's ingredients belong to, which tints its tile. */
export function mainGroup(groups: readonly string[], sections: readonly string[]): string | undefined {
  return byGroup(groups, sections, (section) => section).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];
}

export function GroupDot({ groups, group, className }: { groups: readonly string[]; group: string; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: groupColor(groups, group) }} />;
}

/** Items in the kitchen's group order, keyed by group. */
export function byGroup<T>(groups: readonly string[], items: readonly T[], groupOf: (item: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(groupOf(item), [...(map.get(groupOf(item)) ?? []), item]);
  const order = byGroupOrder(groups);
  return [...map].sort(([a], [b]) => order(a, b));
}

/**
 * A plate ring: one circle split into the food groups of a dish, a week, or a list.
 * Each group gets an arc as long as its share.
 */
export function PlateRing({ groups, sections, size = 32, className }: { groups: readonly string[]; sections: readonly string[]; size?: number; className?: string }) {
  const language = useLanguage();
  const counts = byGroup(groups, sections, (section) => section);
  const total = sections.length;
  const gap = counts.length > 1 ? 4 : 0;
  let start = -gap / 2;
  return (
    <svg viewBox="0 0 36 36" width={size} height={size} className={cn("shrink-0 -rotate-90", className)}
      role="img" aria-label={counts.length ? `${TEXT[language].foodGroups}: ${counts.map(([group, items]) => `${groupLabel(group, language)} ${items.length}`).join(", ")}` : TEXT[language].foodGroups}>
      {counts.length ? counts.map(([group, items]) => {
        const share = (items.length / total) * 100;
        // The radius plus half the stroke stays inside the 36-unit box, so no arc is cut off.
        const arc = <circle key={group} r="14.5" cx="18" cy="18" pathLength={100} fill="none" strokeWidth="6" stroke={groupColor(groups, group)}
          strokeDasharray={`${Math.max(share - gap, 1)} ${100 - Math.max(share - gap, 1)}`} strokeDashoffset={start} />;
        start -= share;
        return arc;
      }) : <circle r="14.5" cx="18" cy="18" pathLength={100} fill="none" strokeWidth="3" strokeDasharray="3 3" className="stroke-[color:var(--surface-border)]" />}
    </svg>
  );
}
