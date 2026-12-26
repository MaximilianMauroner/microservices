"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hasSeveralCells, parseEuroAmount } from "./money-amount-input.js";

/** Today in the browser's own calendar, not UTC, so a balance typed after midnight lands on the right day. */
function localToday() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** Saves one balance. Old balances are fixed in the row where they show. */
export function BalanceForm({
  accountId,
  accountName = false,
  label,
  value,
  onDone,
  onCancel,
}: {
  accountId?: string;
  accountName?: boolean;
  label?: string;
  value?: number;
  onDone: () => void | Promise<void>;
  onCancel?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [amountInvalid, setAmountInvalid] = useState(false);
  const errorId = useId();
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = parseEuroAmount(String(form.get("value") ?? ""));
    setAmountInvalid(amount === undefined);
    if (amount === undefined) {
      setError("Enter the amount as digits, for example 1.234,56 or 1234.56.");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/money/balances", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(accountId ? { accountId } : { accountName: String(form.get("accountName") ?? "") }),
          date: String(form.get("date") ?? ""),
          value: amount,
          currency: "EUR",
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `The balance was not saved (${response.status}).`);
      }
      await onDone();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The balance was not saved.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-wrap items-end gap-2 border-t bg-muted/40 px-4 py-3" onSubmit={(event) => void submit(event)} aria-label={label ? `New balance for ${label}` : "New cash account"}>
      {accountName ? (
        <label className="grid gap-1 text-xs text-muted-foreground">
          Account name
          <Input name="accountName" required maxLength={100} placeholder="Cash account" className="w-48" />
        </label>
      ) : null}
      <label className="grid gap-1 text-xs text-muted-foreground">
        Balance on
        <Input name="date" type="date" required defaultValue={localToday()} className="w-40" />
      </label>
      <label className="grid gap-1 text-xs text-muted-foreground">
        Amount in €
        <Input name="value" required inputMode="decimal" autoFocus placeholder="0,00" aria-invalid={amountInvalid || undefined} aria-describedby={amountInvalid ? errorId : undefined} onPaste={(event) => {
          // The field would turn a new line into a space, and "12 345" is one valid amount.
          if (!hasSeveralCells(event.clipboardData.getData("text"))) return;
          event.preventDefault();
          // The amount from before is not what was meant either.
          event.currentTarget.value = "";
          setAmountInvalid(true);
          setError("That is more than one amount. Copy a single one.");
        }} onChange={(event) => {
          if (amountInvalid && parseEuroAmount(event.currentTarget.value) !== undefined) {
            setAmountInvalid(false);
            setError(undefined);
          }
        }} defaultValue={value === undefined ? undefined : value.toFixed(2).replace(".", ",")} className="w-36 text-right tabular-nums" />
      </label>
      <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save balance"}</Button>
      {onCancel ? <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button> : null}
      {error ? <p id={errorId} className="w-full text-sm text-negative" role="alert">{error}</p> : null}
    </form>
  );
}

