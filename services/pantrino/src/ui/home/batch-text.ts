export const BATCH_TEXT = {
  en: {
    invalidWeight: "Enter a weight above 0 grams or leave it blank.",
    cooked: (count: number) => `Cooked. ${count} ${count === 1 ? "portion" : "portions"} in Use first.`,
    remaining: "Portions still available", noUndo: "With portions already taken, cooking cannot be undone. No diary entry is added.",
    logOne: "Log one portion", log: "Log portion", correct: "Correct batch", weight: "Cooked weight in grams (optional)",
    kcal: "Calories per portion (optional)", perPortion: "Nutrition per portion", updateMine: "Also update my diary entries",
    portions: "Portions", grams: "Grams", save: "Save", queued: "Portion queued for your diary.",
    changed: "This batch changed. Choose a portion again.", missing: "Missing values", batch: "Cooked batch",
    tooLight: "More of this batch is already logged than this weight allows. Check the cooked weight.", leftovers: "Leftovers",
  },
  de: {
    invalidWeight: "Gib ein Gewicht über 0 Gramm ein oder lass das Feld leer.",
    cooked: (count: number) => `Gekocht. ${count} ${count === 1 ? "Portion" : "Portionen"} unter Zuerst verbrauchen.`,
    remaining: "Noch verfügbare Portionen", noUndo: "Wenn Portionen fehlen, lässt sich das Kochen nicht rückgängig machen. Es erfolgt kein Tagebucheintrag.",
    logOne: "Eine Portion eintragen", log: "Portion eintragen", correct: "Gekochte Portionen korrigieren", weight: "Gewicht nach dem Kochen in Gramm (optional)",
    kcal: "Kalorien pro Portion (optional)", perPortion: "Nährwerte pro Portion", updateMine: "Auch meine Tagebucheinträge aktualisieren",
    portions: "Portionen", grams: "Gramm", save: "Speichern", queued: "Portion für dein Tagebuch vorgemerkt.",
    changed: "Die gekochten Portionen haben sich geändert. Wähle die Portion erneut.", missing: "Fehlende Werte", batch: "Gekochte Portionen",
    tooLight: "Davon ist schon mehr eingetragen, als dieses Gewicht zulässt. Prüfe das Gewicht nach dem Kochen.", leftovers: "Reste",
  },
};
