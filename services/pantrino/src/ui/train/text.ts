import type { exercises } from "@tools-platform/service/bodyshop-contract";
import type { KitchenLanguage } from "../language";

type Equipment = (typeof exercises)[keyof typeof exercises]["equipment"];
const equipmentDe: Record<Equipment, string> = {
  Barbell: "Langhantel", Dumbbell: "Kurzhantel", Cable: "Kabelzug", Bodyweight: "Körpergewicht", "Pull-up bar": "Klimmzugstange",
  "Parallel bars": "Barren", Machine: "Gerät", Bench: "Bank", "Resistance band": "Widerstandsband", "Offset weight": "Hebelgewicht",
  "Elastic loop": "Gummiband", "Hand resistance": "Handwiderstand", "Inspiratory trainer": "Atemtrainer",
};

export function equipmentName(equipment: Equipment, language: KitchenLanguage) {
  return language === "de" ? equipmentDe[equipment] : equipment;
}

const en = {
  exerciseCount: (n: number) => n === 1 ? "1 exercise" : `${n} exercises`,
  title: "Train", programs: "Programs", exercises: "Exercises", history: "History", search: "Search by name or equipment",
  start: "Start workout", demo: "Watch in 3D", back: "Train",
  finish: "Finish workout", retry: "Retry save", undo: "Undo last set", log: "Log set", discard: "Discard empty workout",
  sets: "sets", oneSet: "set", set: "Set", reps: "reps", seconds: "sec", side: "each side", rest: "Rest",
  kg: "Load in kg (optional)", rir: "Reps in reserve (optional)", count: "Reps", duration: "Time in seconds",
  previous: "Last set", increase: "You met the target on every set. Try the smallest available weight increase.",
  repeat: "Use the last set as a starting point.", noHits: "No exercises match your search.",
  loading: "Loading workouts…", storage: "Your workout could not be saved or opened on this phone.", tryAgain: "Try again",
  historyNone: "No workouts yet", totals: "Sets in the last seven days",
  complete: "All planned sets are logged.", saved: "Workout saved.", open: "Resume workout",
  offline: "Your finished workout is on this phone. It will sync to Bodyshop when you reconnect.",
  failed: "Bodyshop could not save this workout. Your sets are still on this phone.",
  chart: "Sets logged per day", historyWindow: "Recent workouts",
  setsLogged: "Sets logged", pending: "Waiting to save to Bodyshop.", invalid: "Enter a whole number above zero for reps or time. Load can include decimals. Reps in reserve must be a whole number from 0 to 10.",
  progress: "Workout progress", local: "Workouts stay on this phone.",
  dayLog: "Daily log", calories: "Food energy logged", protein: "Protein logged", sleep: "Sleep", missing: "No entry",
  showSets: "Show sets", hideSets: "Hide sets", demoFailed: "The 3D demo could not load.",
};

export const trainText: Record<KitchenLanguage, typeof en> = {
  en,
  de: {
    exerciseCount: (n: number) => n === 1 ? "1 Übung" : `${n} Übungen`,
    title: "Training", programs: "Programme", exercises: "Übungen", history: "Verlauf", search: "Name oder Gerät suchen",
    start: "Training starten", demo: "In 3D ansehen", back: "Training",
    finish: "Training abschließen", retry: "Speichern wiederholen", undo: "Letzten Satz zurücknehmen", log: "Satz speichern", discard: "Leeres Training verwerfen",
    sets: "Sätze", oneSet: "Satz", set: "Satz", reps: "Wdh.", seconds: "Sek.", side: "je Seite", rest: "Pause",
    kg: "Gewicht in kg (optional)", rir: "Wiederholungen in Reserve (optional)", count: "Wiederholungen", duration: "Dauer in Sekunden",
    previous: "Letzter Satz", increase: "Du hast das Ziel in jedem Satz erreicht. Versuche die kleinste verfügbare Gewichtssteigerung.",
    repeat: "Orientiere dich am letzten Satz.", noHits: "Keine passenden Übungen.",
    loading: "Trainings werden geladen…", storage: "Das Training konnte auf diesem Gerät nicht gespeichert oder geöffnet werden.", tryAgain: "Erneut versuchen",
    historyNone: "Noch keine Trainings", totals: "Sätze der letzten sieben Tage",
    complete: "Alle geplanten Sätze sind erfasst.", saved: "Training gespeichert.", open: "Training fortsetzen",
    offline: "Das fertige Training ist auf deinem Gerät. Es wird bei der nächsten Verbindung mit Bodyshop synchronisiert.",
    failed: "Bodyshop konnte das Training nicht speichern. Deine Sätze bleiben auf diesem Gerät.",
    chart: "Erfasste Sätze pro Tag", historyWindow: "Letzte Trainings",
    setsLogged: "Erfasste Sätze", pending: "Wartet auf Übertragung an Bodyshop.", invalid: "Wiederholungen oder Zeit brauchen eine positive ganze Zahl. Gewichte dürfen Dezimalstellen haben. Für die Reserve sind ganze Zahlen von 0 bis 10 möglich.",
    progress: "Trainingsfortschritt", local: "Trainings bleiben auf diesem Gerät.",
    dayLog: "Tagesprotokoll", calories: "Erfasste Kalorien", protein: "Erfasstes Eiweiß", sleep: "Schlaf", missing: "Kein Eintrag",
    showSets: "Sätze anzeigen", hideSets: "Sätze ausblenden", demoFailed: "Die 3D-Demo konnte nicht geladen werden.",
  },
};
