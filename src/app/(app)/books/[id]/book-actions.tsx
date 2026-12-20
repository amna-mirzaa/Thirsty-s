"use client";

import { useActionState, useState } from "react";
import { Alert, Button, Input, Label } from "@/components/ui";
import { OUTCOME_LABELS, parsePosition, previewEnd, type EndOutcome } from "@/lib/books";
import { formatCents } from "@/lib/money";
import type { TicketType } from "@/lib/inventory";
import { activateBookAction, endBookAction, type FormState } from "../actions";

export function ActivateBookForm({ bookId }: { bookId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(activateBookAction, {});
  const [requestId] = useState(() => crypto.randomUUID());
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="bookId" value={bookId} />
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Put on display (start at ticket 1)"}
      </Button>
    </form>
  );
}

type Book = {
  id: string;
  status: "received" | "active";
  ticketCount: number;
  priceCents: number;
  officialPosition: number;
};

export function EndBookForm({ book, ticketTypes }: { book: Book; ticketTypes: TicketType[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(endBookAction, {});
  const [requestId] = useState(() => crypto.randomUUID());
  const outcomes: EndOutcome[] =
    book.status === "received" ? ["returned", "discarded"] : ["sold_out", "replaced", "closed", "discarded", "returned"];
  const [outcome, setOutcome] = useState<EndOutcome>(outcomes[0]);
  const [finalText, setFinalText] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const needsPosition = book.status === "active" && outcome !== "sold_out";
  const preview =
    book.status === "received"
      ? ({ ok: true, finalPosition: 1, ticketsSold: 0, unusedTickets: book.ticketCount } as const)
      : previewEnd({
          outcome,
          officialPosition: book.officialPosition,
          ticketCount: book.ticketCount,
          finalPosition: needsPosition ? parsePosition(finalText) : null,
        });

  return (
    <form action={action} className="space-y-5" noValidate>
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="bookId" value={book.id} />
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">What happened to this book?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {outcomes.map((o) => (
            <label
              key={o}
              className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 ${
                outcome === o ? "border-blue-700 bg-blue-50" : "border-slate-300 bg-white"
              }`}
            >
              <input
                type="radio"
                name="outcome"
                value={o}
                checked={outcome === o}
                onChange={() => {
                  setOutcome(o);
                  setConfirmed(false);
                }}
              />
              {OUTCOME_LABELS[o]}
            </label>
          ))}
        </div>
      </fieldset>

      {needsPosition ? (
        <div className="max-w-xs">
          <Label htmlFor="finalPosition">Next ticket to sell in this book</Label>
          <Input
            id="finalPosition"
            name="finalPosition"
            inputMode="numeric"
            value={finalText}
            onChange={(e) => {
              setFinalText(e.target.value);
              setConfirmed(false);
            }}
            className="text-2xl"
            aria-describedby="finalHelp"
          />
          <p id="finalHelp" className="mt-1 text-xs text-slate-500">
            Last official count: {book.officialPosition}. All sold = {book.ticketCount + 1}.
          </p>
        </div>
      ) : (
        <input type="hidden" name="finalPosition" value="" />
      )}

      {outcome !== "sold_out" ? (
        <div>
          <Label htmlFor="reason">Reason</Label>
          <Input id="reason" name="reason" maxLength={500} placeholder="e.g. Pack damaged, game ended" />
        </div>
      ) : (
        <input type="hidden" name="reason" value="" />
      )}

      {outcome === "replaced" ? (
        <fieldset className="space-y-3 rounded-md border border-slate-200 p-4">
          <legend className="px-1 text-sm font-semibold">New book (starts at ticket 1)</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="newTicketTypeId">Price per ticket</Label>
              <select
                id="newTicketTypeId"
                name="newTicketTypeId"
                defaultValue={ticketTypes.find((t) => t.price_cents === book.priceCents)?.id}
                className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2"
              >
                {ticketTypes
                  .filter((t) => t.is_active)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {formatCents(t.price_cents)} ({t.default_ticket_count} tickets)
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <Label htmlFor="newTicketCount">Tickets in new book (optional)</Label>
              <Input id="newTicketCount" name="newTicketCount" inputMode="numeric" />
            </div>
            <div>
              <Label htmlFor="newGameNumber">Game number</Label>
              <Input id="newGameNumber" name="newGameNumber" inputMode="numeric" />
            </div>
            <div>
              <Label htmlFor="newBookNumber">Book (pack) number</Label>
              <Input id="newBookNumber" name="newBookNumber" inputMode="numeric" />
            </div>
          </div>
        </fieldset>
      ) : null}

      <div className="rounded-md border border-slate-200 bg-slate-50 p-4" aria-live="polite">
        {preview.ok ? (
          <dl className="grid grid-cols-3 gap-3 text-center">
            <div>
              <dt className="text-xs text-slate-600">Final next ticket</dt>
              <dd className="text-2xl font-bold tabular-nums">{preview.finalPosition}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600">Sold since last count</dt>
              <dd className="text-2xl font-bold tabular-nums">{preview.ticketsSold}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600">Unused (not sales)</dt>
              <dd className="text-2xl font-bold tabular-nums">{preview.unusedTickets}</dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm text-red-800">{preview.error}</p>
        )}
      </div>

      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5 h-5 w-5"
        />
        I checked the book. Ending it is permanent; its history is kept.
      </label>

      <Button type="submit" variant="danger" disabled={pending || !confirmed || !preview.ok}>
        {pending ? "Saving…" : outcome === "replaced" ? "End and put new book on display" : "End this book"}
      </Button>
    </form>
  );
}
