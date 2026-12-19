import { exercises, type WorkoutSet } from "@tools-platform/service/bodyshop-contract";
import { useState } from "react";
import { Button, Field, Sheet, T } from "../kit";
import { useLanguage, useText } from "../language";
import { makeSet } from "./model";
import { trainText } from "./text";

export function SetEditor({ set, save, close }: {
  set: WorkoutSet; save: (next: WorkoutSet) => Promise<void>; close: () => void;
}) {
  const language = useLanguage();
  const text = useText(trainText);
  const move = exercises[set.exercise];
  const [count, setCount] = useState(String(set.count));
  const [kg, setKg] = useState(String(set.kg ?? "").replace(".", language === "de" ? "," : "."));
  const [rir, setRir] = useState(String(set.rir ?? ""));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const next = makeSet(set.exercise, count, kg, rir);
  const label = move.unit === "seconds" ? text.duration : text.count;
  async function submit() {
    if (!next || busy) return;
    setBusy(true);
    try { await save(next); close(); }
    catch { setBusy(false); setFailed(true); }
  }
  return <Sheet open preventDismiss={busy} title={move[language]} onClose={close}
    footer={<Button label={language === "de" ? "Satz speichern" : "Save set"} disabled={busy || !next} onPress={() => void submit()} />}>
    <T>{label}</T><Field editable={!busy} value={count} inputMode="numeric" accessibilityLabel={label} onChangeText={setCount} />
    <T>{text.kg}</T><Field editable={!busy} value={kg} inputMode="decimal" accessibilityLabel={text.kg} onChangeText={setKg} />
    {move.unit === "reps" && <><T>{text.rir}</T><Field editable={!busy} value={rir} inputMode="numeric" accessibilityLabel={text.rir} onChangeText={setRir} /></>}
    {!next && <T muted>{text.invalid}</T>}
    {failed && <T accessibilityRole="alert">{language === "de" ? "Satz nicht gespeichert. Bitte erneut versuchen." : "Set wasn’t saved. Try again."}</T>}
  </Sheet>;
}
