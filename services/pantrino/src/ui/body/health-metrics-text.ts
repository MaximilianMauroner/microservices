import { Platform } from "react-native";

const apple = Platform.OS === "ios";
const provider = apple ? "Apple Health" : "Health Connect";

export const HEALTH_METRICS_TEXT = {
  en: {
    title: "Health metrics", manage: "Manage read permissions", granted: apple ? "Permission requested" : "Allowed", denied: apple ? "Request access" : "Access off",
    permissionCheckFailed: `Could not check ${provider} permissions.`,
    permissionRequestFailed: `Could not open the permission request. Try managing access in ${provider}.`,
    readOnly: "Pantrino uses these permissions to show charts in Insights. The data stays on your phone.",
    choose: "Choose a metric",
    previous: "Previous date", next: "Next date", settings: `Open ${provider}`,
    partial: "Today so far",
    finished: "Average uses finished days", updateAction: "Open Google Play",
    activity: "Activity", measurements: "Body and heart",
    intro: `${provider} · read-only on this phone`,
    loading: `Reading ${provider}…`, unavailable: `${provider} is unavailable on this device.`,
    update: `Update ${provider} to read these metrics.`,
    permission: `Choose which measurements Pantrino can read in ${provider}.`,
    allow: "Choose read permissions", retry: "Try again", failed: `Could not read this metric from ${provider}.`,
    empty: `No records for this metric in the selected period. Check whether your health app shares it with ${provider}.`,
    missing: "No data", average: "Average of recorded days",
    coverage: (count: number, days: number) => `${count} of ${days} days recorded · Today may be incomplete`,
    metric: {
      activeCalories: "Active calories burned", distance: apple ? "Walking and running distance" : "Distance", elevation: "Elevation gained", exercise: "Exercise time",
      floors: "Floors climbed", speed: apple ? "Average walking speed" : "Average speed", totalCalories: "Total calories burned", bodyFat: "Body fat",
      heartRate: "Average heart rate", restingHeartRate: "Resting heart rate",
    },
  },
  de: {
    title: "Gesundheitswerte", manage: "Leseberechtigungen verwalten", granted: apple ? "Zugriff angefragt" : "Erlaubt", denied: apple ? "Zugriff anfragen" : "Kein Zugriff",
    permissionCheckFailed: `Die Berechtigungen für ${provider} konnten nicht geprüft werden.`,
    permissionRequestFailed: `Die Berechtigungsanfrage konnte nicht geöffnet werden. Verwalte den Zugriff in ${provider}.`,
    readOnly: "Pantrino nutzt diese Berechtigungen für Diagramme in der Auswertung. Die Daten bleiben auf deinem Gerät.",
    choose: "Messwert auswählen",
    previous: "Vorheriges Datum", next: "Nächstes Datum", settings: `${provider} öffnen`,
    partial: "Heute bisher",
    finished: "Durchschnitt für abgeschlossene Tage", updateAction: "Google Play öffnen",
    activity: "Aktivität", measurements: "Körper und Herz",
    intro: `${provider} · nur Lesezugriff auf diesem Gerät`,
    loading: `${provider} wird gelesen…`, unavailable: `${provider} ist auf diesem Gerät nicht verfügbar.`,
    update: `Aktualisiere ${provider}, um diese Messwerte zu lesen.`,
    permission: `Wähle in ${provider}, welche Messwerte Pantrino lesen darf.`,
    allow: "Leseberechtigungen auswählen", retry: "Erneut versuchen", failed: `Dieser Messwert konnte nicht aus ${provider} gelesen werden.`,
    empty: `Für diesen Messwert gibt es im ausgewählten Zeitraum keine Daten. Prüfe, ob deine Gesundheits-App ihn mit ${provider} teilt.`,
    missing: "Keine Daten", average: "Durchschnitt der erfassten Tage",
    coverage: (count: number, days: number) => `${count} von ${days} Tagen erfasst · Heute kann unvollständig sein`,
    metric: {
      activeCalories: "Aktivkalorien", distance: apple ? "Geh- und Laufdistanz" : "Distanz", elevation: "Höhenmeter", exercise: "Trainingsdauer",
      floors: "Etagen", speed: apple ? "Ø Gehgeschwindigkeit" : "Ø Geschwindigkeit", totalCalories: "Kalorienverbrauch gesamt", bodyFat: "Körperfett",
      heartRate: "Ø Herzfrequenz", restingHeartRate: "Ruhepuls",
    },
  },
};
