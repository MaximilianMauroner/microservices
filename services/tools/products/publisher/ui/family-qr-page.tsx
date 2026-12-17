import { useEffect, useRef, useState } from "react";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { Alert } from "../../../platform/ui/components/ui/alert.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { Card } from "../../../platform/ui/components/ui/card.js";
import { FilePicker } from "../../../platform/ui/components/file-picker.js";
import { Input } from "../../../platform/ui/components/ui/input.js";
import { formatDateTime } from "../../../platform/ui/lib/format-date.js";
import { LocalTimestamp } from "../../../platform/ui/components/local-time.js";
import { favicons } from "../../../platform/ui/favicons.js";
import type { UploadSummary } from "../../../platform/protected-data.js";
import { uploadDirectFile } from "./direct-upload.js";
import { familyQrFile, FAMILY_QR_PROJECT } from "./family-qr.js";

export function FamilyQrPage({ initial }: { initial: UploadSummary | null }) {
  const [shared, setShared] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const operation = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // The picked screenshot waits here so it can be checked before it replaces what everyone with the link sees.
  const [pending, setPending] = useState<{ file: File; preview: string }>();

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => () => { if (pending) URL.revokeObjectURL(pending.preview); }, [pending]);

  function choose(file: File | undefined) {
    setMessage("");
    setPending(file ? { file, preview: URL.createObjectURL(file) } : undefined);
  }

  async function upload(image: File) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setMessage("");
    try {
      const file = await familyQrFile(image);
      const result = await uploadDirectFile(file, {
        onProgress: () => {},
        onProcessing: () => {},
        registerXhr: () => {},
        isCancelled: () => controller.signal.aborted,
        signal: controller.signal
      }, { kind: "html", project: FAMILY_QR_PROJECT, ...(shared ? { replaceId: shared.id } : {}) });
      setShared(result);
      setPending(undefined);
      setMessage("Screenshot published. Your family can use the share link below.");
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Upload failed. Try again.");
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  async function copyLink() {
    if (!shared) return;
    try {
      await navigator.clipboard.writeText(shared.url);
      setMessage("Share link copied.");
    } catch {
      setMessage("Could not copy the link. Select and copy it from the field below.");
    }
  }

  return <>
    <AppShell product="Publisher" accent="violet" icon={favicons.publisher} />
    <main id="main" className="tools-page">
      <PageHeader title="Family QR" facts="Upload a fresh screenshot. Keep the same share link." />
      <Card className="max-w-2xl gap-4 p-6">
        <p>Open the family verification QR in Spotify. Take a screenshot and upload it here. Each upload replaces the image at your existing share link.</p>
        <Alert>Spotify changes its code every few seconds. A screenshot may expire before someone scans it. Uploading does not extend its life.</Alert>
        <p className="text-sm text-muted-foreground">Anyone with the link can see the screenshot. Crop out private information first. PNG, JPEG, or WebP, up to 4 MB.</p>
        <FilePicker label={pending ? "Choose a different screenshot" : "Choose QR screenshot"} inputRef={input} accept="image/png,image/jpeg,image/webp" disabled={busy}
          fileName={pending?.file.name} emptyText="No screenshot chosen" onChoose={choose} />
        {pending ? <div className="grid gap-3 rounded-lg border p-3">
          <img src={pending.preview} alt="Screenshot to publish" className="max-h-72 w-auto justify-self-start rounded-md object-contain" />
          <p className="text-sm text-muted-foreground">{shared ? "Publishing replaces the image at your existing link." : "Publishing creates your permanent share link."}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => void upload(pending.file)}>{busy ? "Publishing…" : "Publish screenshot"}</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => { choose(undefined); if (input.current) input.current.value = ""; }}>Remove</Button>
          </div>
        </div> : null}
        <p role="status" aria-live="polite">{busy ? "Publishing screenshot…" : message}</p>
        {shared ? <section className="grid gap-3" aria-label="Permanent share link">
          <label htmlFor="family-qr-link" className="text-sm font-medium">Permanent share link</label>
          <Input id="family-qr-link" readOnly value={shared.url} onFocus={event => event.currentTarget.select()} />
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => void copyLink()}>Copy link</Button>
            <Button nativeButton={false} variant="outline" render={<a href={shared.url} target="_blank" rel="noreferrer" />}>Open shared page</Button>
          </div>
          <p className="text-sm text-muted-foreground">Last upload <LocalTimestamp value={shared.updatedAt} fallback={formatDateTime(shared.updatedAt)} />. The shared page refreshes every 3 seconds. Open it on a second screen to scan with a phone. You can revoke this link in Library.</p>
        </section> : <p className="text-sm text-muted-foreground">Your first upload creates the permanent share link.</p>}
      </Card>
    </main>
  </>;
}
