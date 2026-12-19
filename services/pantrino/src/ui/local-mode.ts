import { type KitchenLanguage, useText } from "./language";

const en = {
  title: "Local only",
  useLocal: "Use without an account",
  returnLocal: "Return to local kitchen",
  signIn: "Sign in",
  limits: "Data stays on this device. Uninstalling deletes it. Sync, cloud backup, product lookup and Bodyshop require an account.",
  separate: "Signing in keeps your local kitchen separate and offline.",
  accountWarning: "Your account stays signed in on this device. Account sync pauses while you use the local kitchen. Signing in with a different account later deletes the previous account's data and unsent changes from this device.",
  saving: "Saving on this device",
  failed: "Not saved. The phone could not store a change. Try it again.",
  openFailed: "The kitchen could not be opened or saved. Try again. Your local data has not been uploaded.",
  history: "Your local meal history starts when you created this kitchen.",
};

const TEXT: Record<KitchenLanguage, typeof en> = {
  en,
  de: {
    title: "Nur lokal",
    useLocal: "Ohne Konto verwenden",
    returnLocal: "Zur lokalen Küche zurück",
    signIn: "Anmelden",
    limits: "Daten bleiben auf diesem Gerät. Deinstallieren löscht sie. Für Synchronisierung, Cloud-Backup, Produktsuche und Bodyshop brauchst du ein Konto.",
    separate: "Deine lokale Küche bleibt nach der Anmeldung getrennt und offline.",
    accountWarning: "Dein Konto bleibt auf diesem Gerät angemeldet. Die Kontosynchronisierung pausiert, solange du die lokale Küche verwendest. Wenn du dich später mit einem anderen Konto anmeldest, werden die Daten und noch nicht gesendeten Änderungen des vorherigen Kontos von diesem Gerät gelöscht.",
    saving: "Wird auf diesem Gerät gespeichert",
    failed: "Nicht gespeichert. Das Gerät konnte eine Änderung nicht speichern. Versuch es noch einmal.",
    openFailed: "Die Küche konnte nicht geöffnet oder gespeichert werden. Versuch es erneut. Deine lokalen Daten wurden nicht hochgeladen.",
    history: "Dein lokaler Speiseplan beginnt mit dem Erstellen dieser Küche.",
  },
};

export const useLocalText = () => useText(TEXT);
