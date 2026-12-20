"use client";

import { useActionState, useMemo, useState } from "react";
import { Alert, Button, Input } from "@/components/ui";
import { parseNext, previewLine, type ClosingSheet, type SheetLine } from "@/lib/closing";
import { formatCents } from "@/lib/money";
import {
  finalizeClosingAction,
  reopenClosingAction,
  saveClosingAction,
  type ClosingFormState,
} from "./actions";

function label(l: SheetLine) {
  return `${l.game_number}-${l.book_number}`;
}

export function ClosingForm({ sheet, canFinalize }: { sheet: ClosingSheet; canFinalize: boolean }) {
  const [state, action, pending] = useActionState<ClosingFormState, FormData>(saveClosingAction, {});
  const [requestId] = useState(() => crypto.randomUUID());
  const closing = sheet.closing;
  const showMoney = sheet.is_owner;
  // A submitted closing is changed only by sending it back to draft first.
  const readOnly = closing?.status === "finalized" || closing?.status === "submitted";

  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(sheet.lines.map((l) => [l.book_id, l.next_position == null ? "" : String(l.next_position)])),
  );
  const [wholePeriod, setWholePeriod] = useState(false);

  const previews = useMemo(
    () => sheet.lines.map((l) => ({ line: l, preview: previewLine(l, values[l.book_id] ?? "") })),
    [sheet.lines, values],
  );
  const errors = previews.filter((p) => p.preview.state === "error").length;
  const missing = previews.filter((p) => p.preview.state === "empty").length;
  const totals = previews.reduce(
    (t, { preview }) =>
      preview.state === "ok" ? { tickets: t.tickets + preview.sold, cents: t.cents + preview.salesCents } : t,
    { tickets: 0, cents: 0 },
  );

  const payload = JSON.stringify(
    sheet.lines
      .filter((l) => !l.is_book_end)
      .map((l) => {
        const p = parseNext(values[l.book_id] ?? "");
        return { book_id: l.book_id, next_position: typeof p === "number" ? p : null };
      }),
  );

  const needsPeriodChoice = !closing && sheet.gap !== null;

  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="requestId" value={requestId} />
        <input type="hidden" name="businessDate" value={sheet.business_date} />
        <input type="hidden" name="version" value={closing ? String(closing.version) : ""} />
        <input type="hidden" name="lines" value={payload} />
        <input
          type="hidden"
          name="periodStart"
          value={needsPeriodChoice && wholePeriod && sheet.gap ? sheet.gap.from : ""}
        />

        {state.error ? <Alert tone="error">{state.error}</Alert> : null}

        {needsPeriodChoice && sheet.gap ? (
          <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <input
              type="checkbox"
              className="mt-0.5 h-5 w-5"
              checked={wholePeriod}
              onChange={(e) => setWholePeriod(e.target.checked)}
            />
            <span>
              Record this as one closing covering <strong>{sheet.gap.from}</strong> to{" "}
              <strong>{sheet.business_date}</strong>. Sales will be shown for the whole period, not split by day.
            </span>
          </label>
        ) : null}

        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Book</th>
                <th className="hidden px-3 py-2 font-medium sm:table-cell">Price</th>
                <th className="px-2 py-2 font-medium sm:px-3">Last</th>
                <th className="px-2 py-2 font-medium sm:px-3">Next ticket</th>
                <th className="px-2 py-2 font-medium sm:px-3">Sold</th>
                {showMoney ? <th className="px-3 py-2 font-medium">Sales</th> : null}
                <th className="hidden px-3 py-2 font-medium sm:table-cell">Left</th>
              </tr>
            </thead>
            <tbody>
              {previews.map(({ line, preview }) => {
                const id = `next-${line.book_id}`;
                const err = preview.state === "error" ? preview.error : null;
                return (
                  <tr key={line.book_id} className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 font-medium">
                      <span className="whitespace-nowrap">{label(line)}</span>
                      <span className="block text-xs font-normal text-slate-600 sm:hidden">
                        {formatCents(line.price_cents)}
                      </span>
                      {line.is_book_end ? (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-700 sm:ml-2">ended</span>
                      ) : null}
                    </td>
                    <td className="hidden px-3 py-2 tabular-nums sm:table-cell">{formatCents(line.price_cents)}</td>
                    <td className="px-2 py-2 tabular-nums sm:px-3">{line.previous_position}</td>
                    <td className="px-2 py-2 sm:px-3">
                      {line.is_book_end || readOnly ? (
                        <span className="text-lg font-bold tabular-nums">
                          {line.is_book_end ? line.fixed_next : (values[line.book_id] || "—")}
                        </span>
                      ) : (
                        <>
                          <label htmlFor={id} className="sr-only">
                            Next ticket for book {label(line)}
                          </label>
                          <Input
                            id={id}
                            inputMode="numeric"
                            autoComplete="off"
                            value={values[line.book_id] ?? ""}
                            onChange={(e) => setValues((v) => ({ ...v, [line.book_id]: e.target.value }))}
                            aria-invalid={err ? true : undefined}
                            aria-describedby={err ? `${id}-err` : undefined}
                            className={`w-20 text-lg font-bold tabular-nums ${err ? "border-red-600" : ""}`}
                          />
                          {err ? (
                            <p id={`${id}-err`} className="mt-1 text-xs text-red-700">
                              {err}
                            </p>
                          ) : null}
                        </>
                      )}
                    </td>
                    <td className="px-2 py-2 text-lg font-bold tabular-nums sm:px-3">
                      {preview.state === "ok" ? preview.sold : "—"}
                    </td>
                    {showMoney ? (
                      <td className="px-3 py-2 tabular-nums">
                        {preview.state === "ok" ? formatCents(preview.salesCents) : "—"}
                      </td>
                    ) : null}
                    <td className="hidden px-3 py-2 tabular-nums sm:table-cell">
                      {preview.state === "ok" ? preview.remaining : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-live="polite">
          <Stat label="Tickets sold" value={String(totals.tickets)} />
          {showMoney ? <Stat label="Sales" value={formatCents(totals.cents)} /> : null}
          <Stat label="Books not entered" value={String(missing)} warn={missing > 0} />
          <Stat label="Rows with problems" value={String(errors)} warn={errors > 0} />
        </dl>

        {readOnly ? null : (
          <div className="flex flex-wrap gap-3">
            <Button type="submit" name="intent" value="draft" variant="secondary" disabled={pending || errors > 0}>
              {pending ? "Saving…" : "Save draft"}
            </Button>
            <Button
              type="submit"
              name="intent"
              value="submit"
              disabled={pending || errors > 0 || missing > 0 || sheet.lines.length === 0}
            >
              {pending ? "Saving…" : sheet.is_owner ? "Submit for finalizing" : "Submit to owner"}
            </Button>
          </div>
        )}
      </form>

      {canFinalize && closing?.status === "submitted" ? (
        <OwnerSteps sheet={sheet} />
      ) : null}
    </div>
  );
}

function OwnerSteps({ sheet }: { sheet: ClosingSheet }) {
  const closing = sheet.closing!;
  const [fState, finalize, fPending] = useActionState<ClosingFormState, FormData>(finalizeClosingAction, {});
  const [rState, reopen, rPending] = useActionState<ClosingFormState, FormData>(reopenClosingAction, {});
  const [fId] = useState(() => crypto.randomUUID());
  const [rId] = useState(() => crypto.randomUUID());
  const [confirmed, setConfirmed] = useState(false);
  const hidden = (rid: string) => (
    <>
      <input type="hidden" name="requestId" value={rid} />
      <input type="hidden" name="closingId" value={closing.id} />
      <input type="hidden" name="businessDate" value={sheet.business_date} />
      <input type="hidden" name="version" value={closing.version} />
    </>
  );
  return (
    <section className="space-y-3 rounded-lg border border-green-300 bg-green-50 p-4">
      <h2 className="text-lg font-semibold text-green-950">Finalize this closing</h2>
      <p className="text-sm text-green-950">
        Finalizing makes these numbers official. They become the starting point for the next closing and can only
        be changed later through a recorded correction.
      </p>
      {fState.error ? <Alert tone="error">{fState.error}</Alert> : null}
      {rState.error ? <Alert tone="error">{rState.error}</Alert> : null}
      <form action={finalize} className="space-y-3">
        {hidden(fId)}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          I checked the numbers against the books.
        </label>
        <Button type="submit" disabled={!confirmed || fPending || rPending}>
          {fPending ? "Finalizing…" : "Finalize closing"}
        </Button>
      </form>
      <form action={reopen}>
        {hidden(rId)}
        <Button type="submit" variant="secondary" disabled={fPending || rPending}>
          {rPending ? "Saving…" : "Send back to draft"}
        </Button>
      </form>
    </section>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 ${warn ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}>
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className="text-2xl font-bold tabular-nums">{value}</dd>
    </div>
  );
}
