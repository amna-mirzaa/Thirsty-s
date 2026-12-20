"use client";

import { useActionState, useState } from "react";
import { Alert, Button, Input, Label } from "@/components/ui";
import { formatCents } from "@/lib/money";
import type { TicketType } from "@/lib/inventory";
import { addBookAction, type FormState } from "../actions";

export function AddBookForm({ ticketTypes }: { ticketTypes: TicketType[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addBookAction, {});
  // One id per form: a double click or retry is recognised by the server.
  const [requestId] = useState(() => crypto.randomUUID());
  const [typeId, setTypeId] = useState("");
  const selected = ticketTypes.find((t) => t.id === typeId);

  return (
    <form action={action} className="space-y-5" noValidate>
      <input type="hidden" name="requestId" value={requestId} />
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">Price per ticket</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {ticketTypes
            .filter((t) => t.is_active)
            .map((t) => (
              <label
                key={t.id}
                className={`cursor-pointer rounded-md border px-3 py-3 text-center text-lg font-bold ${
                  typeId === t.id ? "border-blue-700 bg-blue-50 text-blue-800" : "border-slate-300 bg-white"
                }`}
              >
                <input
                  type="radio"
                  name="ticketTypeId"
                  value={t.id}
                  className="sr-only"
                  onChange={() => setTypeId(t.id)}
                  required
                />
                {formatCents(t.price_cents).replace(".00", "")}
              </label>
            ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="gameNumber">Game number</Label>
          <Input id="gameNumber" name="gameNumber" inputMode="numeric" required maxLength={20} />
        </div>
        <div>
          <Label htmlFor="bookNumber">Book (pack) number</Label>
          <Input id="bookNumber" name="bookNumber" inputMode="numeric" required maxLength={30} />
        </div>
        <div>
          <Label htmlFor="ticketCount">Tickets in this book</Label>
          <Input
            id="ticketCount"
            name="ticketCount"
            inputMode="numeric"
            placeholder={selected ? String(selected.default_ticket_count) : "Choose a price first"}
          />
          <p className="mt-1 text-xs text-slate-500">
            Leave blank to use the usual {selected ? selected.default_ticket_count : "count"} for this price.
          </p>
        </div>
        <div className="flex items-end">
          <label className="flex items-center gap-2 text-sm text-slate-800">
            <input type="checkbox" name="activate" defaultChecked className="h-5 w-5" />
            Put on display now (starts at ticket 1)
          </label>
        </div>
      </div>

      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Add book"}
      </Button>
    </form>
  );
}
