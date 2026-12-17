import { useRouter } from "@tanstack/react-router";
import { FileSpreadsheetIcon } from "lucide-react";
import { useState } from "react";
import { FilePicker } from "../../../platform/ui/components/file-picker.js";
import { LocalTimestamp } from "../../../platform/ui/components/local-time.js";
import { Segmented } from "../../../platform/ui/components/segmented.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { Input } from "../../../platform/ui/components/ui/input.js";
import { toast } from "../../../platform/ui/components/ui/toast.js";
import { countLabel } from "../../../platform/ui/lib/count-label.js";
import type { getBodyshopSettings } from "../server-functions.js";
import type { ImportPreview, ImportReceipt } from "../service.js";
import type { SettingKey } from "../settings.js";
import { BodyshopPage, ConfirmAction, Field, fmt, messageOf, numberOrNull, tint, useBodyshopAction } from "./kit.js";

type Data = Awaited<ReturnType<typeof getBodyshopSettings>>;

const TARGETS: readonly SettingKey[] = ["calorieTarget", "proteinTarget", "carbTarget", "fatTarget", "fiberTarget", "goalLow", "goalHigh", "rateTargetPercent"];
const SEX_OPTIONS = [["", "Not set"], ["Male", "Male"], ["Female", "Female"]] as const;

export function SettingsPage({ data }: { data: Data }) {
  return (
    <BodyshopPage title="Settings" facts="Targets, the facts about you that the model uses, and the import from your Eating workbook.">
      <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
        <div className="grid gap-5">
          <SettingsForm data={data} keys={TARGETS} title="Targets" />
          <ProfileCard data={data} />
        </div>
        <ImportCard data={data} />
        <details className="bs-panel lg:col-span-2">
          <summary className="bs-title cursor-pointer px-4 py-3.5 text-[1.0625rem]">Model settings</summary>
          <div className="border-t border-(--bs-line) p-4">
            <SettingsForm data={data} keys={(Object.keys(data.labels) as SettingKey[]).filter((key) => !TARGETS.includes(key) && key !== "heightCm")} plain />
          </div>
        </details>
      </div>
    </BodyshopPage>
  );
}

/** Birthday, sex, and height. The resting energy equation needs all three; the age follows from the birthday. */
function ProfileCard({ data }: { data: Data }) {
  const { run, pending } = useBodyshopAction();
  const [birthday, setBirthday] = useState(data.profile.birthday ?? "");
  const [sex, setSex] = useState<(typeof SEX_OPTIONS)[number][0]>(data.profile.sex ?? "");
  const [height, setHeight] = useState(String(data.settings.heightCm));
  const heightValue = numberOrNull(height);
  // A typo in the height must block the save. Treating it as unchanged would save the birthday and quietly drop the height.
  const heightError = heightValue === null || heightValue < 50 || heightValue > 260 ? "Enter your height in cm, between 50 and 260." : undefined;
  const profileChanged = birthday !== (data.profile.birthday ?? "") || sex !== (data.profile.sex ?? "");
  const heightChanged = heightValue !== null && heightValue !== data.settings.heightCm;
  const today = new Date().toISOString().slice(0, 10);
  const age = birthday ? Number(today.slice(0, 4)) - Number(birthday.slice(0, 4)) - (today.slice(5) < birthday.slice(5) ? 1 : 0) : null;
  async function save() {
    if (heightError) return;
    if (profileChanged && !await run({ type: "profile.update", birthday: birthday || null, sex: sex || null }, heightChanged ? undefined : "Saved")) return;
    if (heightChanged) await run({ type: "settings.update", values: { heightCm: heightValue } as Record<SettingKey, number> }, "Saved");
  }
  return (
    <section className="bs-panel grid gap-4 p-4" style={tint("var(--bs-settings)", 12)}>
      <div>
        <h2 className="bs-title text-[1.0625rem]">You</h2>
        <p className="bs-quiet mt-1 text-[0.8125rem]">For the resting energy estimate on Progress. Bodyshop keeps them encrypted with your other records.</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Birthday" hint={age !== null ? `${age} years old today.` : undefined}><Input type="date" value={birthday} max={today} onChange={(event) => setBirthday(event.target.value)} /></Field>
        <Field label="Height in cm" error={heightError}><Input inputMode="decimal" value={height} onChange={(event) => setHeight(event.target.value)} /></Field>
      </div>
      <div className="grid gap-1.5 text-sm">
        <span className="font-medium">Sex</span>
        <Segmented label="Sex" options={SEX_OPTIONS} value={sex} onValue={setSex} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void save()} disabled={pending || Boolean(heightError) || !(profileChanged || heightChanged)}>{pending ? "Saving…" : "Save"}</Button>
        {heightError && profileChanged ? <p className="bs-quiet text-sm" aria-live="polite">Fix the height to save.</p> : null}
      </div>
    </section>
  );
}

function SettingsForm({ data, keys, title, plain }: { data: Data; keys: readonly SettingKey[]; title?: string; plain?: boolean }) {
  const { run, pending } = useBodyshopAction();
  const [values, setValues] = useState(() => Object.fromEntries(keys.map((key) => [key, String(data.settings[key])])) as Record<SettingKey, string>);
  const changed = keys.filter((key) => numberOrNull(values[key]) !== null && numberOrNull(values[key]) !== data.settings[key]);
  // Every setting needs a number. Saving the valid edits while silently dropping a typo would report a false success.
  const invalid = keys.filter((key) => numberOrNull(values[key]) === null);
  const form = (
    <form className="grid gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (invalid.length) return;
      void run({ type: "settings.update", values: Object.fromEntries(changed.map((key) => [key, numberOrNull(values[key])!])) as Record<SettingKey, number> }, "Settings saved");
    }}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {keys.map((key) => (
          <Field key={key} label={data.labels[key]} error={invalid.includes(key) ? "Enter a number." : undefined} hint={data.rows.find((row) => row.label.toLowerCase() === data.labels[key].toLowerCase())?.unit}>
            <Input inputMode="decimal" value={values[key]} onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
          </Field>
        ))}
      </div>
      <div><Button type="submit" disabled={pending || !changed.length || invalid.length > 0}>{pending ? "Saving…" : changed.length ? `Save ${countLabel(changed.length, "change")}` : "Save"}</Button></div>
    </form>
  );
  if (plain) return form;
  return (
    <section className="bs-panel p-4">
      <h2 className="bs-title mb-4 text-[1.0625rem]">{title}</h2>
      {form}
    </section>
  );
}

const READ_FAILED = "The workbook could not be read. Download it again as Microsoft Excel (.xlsx) and choose it here.";
const IMPORT_FAILED = "The workbook could not be imported. Choose the file again to check it, then import.";

/**
 * Sends the workbook and returns the answer. Failures become sentences you can act on. The server's own
 * workbook checks, such as a missing sheet, pass through; network and parser errors do not.
 */
export async function sendWorkbook(path: string, form: FormData, fallback = READ_FAILED): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, { method: "POST", body: form, credentials: "same-origin" });
  } catch {
    throw new Error("Bodyshop could not reach the server. Check the connection, then choose the file again.");
  }
  const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined;
  if (!response.ok) {
    if (response.status === 401) throw new Error("Your session ended. Sign in again, then choose the file again.");
    if (response.status === 403) throw new Error("Reload the page, then choose the file again.");
    throw new Error(messageOf(typeof body?.message === "string" ? body.message : undefined, fallback));
  }
  if (body === undefined) throw new Error("The server's answer could not be read. Choose the file again.");
  return body;
}

function ImportCard({ data }: { data: Data }) {
  const router = useRouter();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<ImportPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function check(chosen: File) {
    setFile(chosen); setPreview(undefined); setError(undefined); setBusy(true);
    const form = new FormData();
    form.set("file", chosen);
    try { setPreview(await sendWorkbook("/api/bodyshop/import/preview", form) as ImportPreview); } catch (failure) { setError(messageOf(failure, READ_FAILED)); } finally { setBusy(false); }
  }
  async function commit() {
    if (!file || !preview) return;
    setBusy(true);
    const form = new FormData();
    form.set("file", file);
    form.set("expectedDigest", preview.digest);
    form.set("expectedChangeMark", preview.changeMark);
    try {
      const result = await sendWorkbook("/api/bodyshop/import", form, IMPORT_FAILED) as { receipt: ImportReceipt; replay: boolean };
      toast.add({ title: result.replay ? "This file was imported before" : "Workbook imported", description: `${countLabel(result.receipt.records.entry, "food entry", "food entries")}, ${countLabel(result.receipt.records.weight, "weight")}.`, type: "success" });
      setPreview(undefined); setFile(undefined);
      await router.invalidate();
    } catch (failure) {
      setError(messageOf(failure, IMPORT_FAILED));
    } finally { setBusy(false); }
  }

  const rec = preview?.reconciliation;
  return (
    <section className="bs-panel grid gap-3 p-4">
      <h2 className="bs-title flex items-center gap-2 text-[1.0625rem]"><FileSpreadsheetIcon className="bs-quiet size-4" aria-hidden />Import the Eating workbook</h2>
      <p className="bs-quiet text-[0.8125rem] leading-relaxed">
        In Google Sheets choose File, Download, Microsoft Excel (.xlsx), then pick the file here. Bodyshop checks it first and writes nothing until you import.
        A new import replaces the records of earlier imports. Food and weights you logged in Bodyshop stay.
      </p>
      <FilePicker label="Choose workbook" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy}
        fileName={file?.name} emptyText="No workbook chosen" onChoose={(chosen) => { if (chosen) void check(chosen); }} />
      {busy && !preview ? <p className="text-sm text-muted-foreground">Reading the workbook…</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {preview && rec ? (
        <div className="grid gap-3 text-sm">
          <p>
            <strong className="font-semibold">{rec.matchingDays} of {rec.days} days</strong> match the Daily sheet,
            and <strong className="font-semibold">{rec.matchingWeights} of {rec.weights} days</strong> match the weight trend.
          </p>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-muted-foreground sm:grid-cols-3">
            {preview.sheets.map((sheet) => <li key={sheet.sheet}>{sheet.sheet}: {sheet.imported}{sheet.skipped.length ? ` (${sheet.skipped.length} skipped)` : ""}</li>)}
          </ul>
          {preview.errors.length ? (
            <div role="alert" className="rounded-lg border border-destructive/50 p-3">
              <p className="font-semibold text-destructive">Fix these in the sheet first</p>
              <ul className="mt-1 list-disc pl-5">{preview.errors.slice(0, 20).map((note) => <li key={`${note.source}${note.message}`}>{note.source}: {note.message}</li>)}</ul>
            </div>
          ) : null}
          {rec.differences.length || rec.weightDifferences.length ? (
            <details className="rounded-lg border border-(--surface-border) p-3">
              <summary className="cursor-pointer font-medium">Differences ({rec.differences.length + rec.weightDifferences.length})</summary>
              <table className="mt-2 w-full text-left text-xs tabular-nums">
                <thead className="text-muted-foreground"><tr><th className="py-1 font-medium">Day</th><th className="font-medium">Value</th><th className="font-medium">Sheet</th><th className="font-medium">Bodyshop</th></tr></thead>
                <tbody>
                  {[...rec.differences, ...rec.weightDifferences].slice(0, 100).map((one) => (
                    <tr key={`${one.day}${one.field}`} className="border-t border-(--surface-border)"><td className="py-1">{one.day}</td><td>{one.field}</td><td>{typeof one.sheet === "number" ? fmt(one.sheet, 2) : one.sheet ?? "–"}</td><td>{typeof one.bodyshop === "number" ? fmt(one.bodyshop, 2) : one.bodyshop ?? "–"}</td></tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}
          {preview.warnings.length ? (
            <details className="rounded-lg border border-(--surface-border) p-3">
              <summary className="cursor-pointer font-medium">Notes ({preview.warnings.length})</summary>
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">{preview.warnings.map((note) => <li key={`${note.source}${note.message}`}>{note.source}: {note.message}</li>)}</ul>
            </details>
          ) : null}
          {preview.overlap.entries || preview.overlap.weights ? (
            <p className="text-muted-foreground">You logged {countLabel(preview.overlap.entries, "food")} and {countLabel(preview.overlap.weights, "weight")} in Bodyshop on days the workbook also covers. They stay, so check those days for doubles after the import.</p>
          ) : null}
          {preview.replacedChanges ? (
            <p role="alert" style={{ color: "var(--bs-flag)" }}>You corrected or removed {countLabel(preview.replacedChanges, "imported record")} in Bodyshop. This import replaces them with the workbook's rows, so make the same changes in the sheet first.</p>
          ) : null}
          {preview.previous ? <p className="text-muted-foreground">This replaces the import of {preview.previous.fileName} from <LocalTimestamp value={preview.previous.importedAt} fallback={preview.previous.importedAt.slice(0, 10)} />.</p> : null}
          <div>{preview.previous ? <ConfirmAction trigger={<Button disabled={busy || preview.errors.length > 0}>{busy ? "Importing…" : `Import ${fmt(Object.values(preview.records).reduce((sum, count) => sum + count, 0))} records…`}</Button>} title="Replace the previous import?" description="This replaces earlier imported records, including corrections made in Bodyshop. Records logged in Bodyshop stay." action="Replace import" onConfirm={() => void commit()} /> : <Button onClick={() => void commit()} disabled={busy || preview.errors.length > 0}>{busy ? "Importing…" : `Import ${fmt(Object.values(preview.records).reduce((sum, count) => sum + count, 0))} records`}</Button>}</div>
        </div>
      ) : null}
      {data.imports.length ? (
        <div className="border-t border-(--surface-border) pt-3 text-sm">
          <p className="font-medium">Earlier imports</p>
          <ul className="mt-1 grid gap-1 text-muted-foreground">
            {data.imports.map((one) => <li key={one.id}><LocalTimestamp value={one.importedAt} fallback={one.importedAt.slice(0, 10)} />: {one.fileName}, {countLabel(one.records.entry, "food")}, {one.matchingDays} of {one.days} days matched</li>)}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
