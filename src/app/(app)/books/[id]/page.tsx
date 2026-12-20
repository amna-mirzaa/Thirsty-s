import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert, Card } from "@/components/ui";
import { RemainingBar } from "@/components/remaining-bar";
import { requireStaff } from "@/lib/auth";
import { bookLabel, getInventory, getTicketTypes, STATUS_LABELS } from "@/lib/inventory";
import { formatCents } from "@/lib/money";
import { can } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { ActivateBookForm, EndBookForm } from "./book-actions";

const DONE_MESSAGES: Record<string, string> = {
  added: "Book added.",
  activated: "Book is on display, starting at ticket 1.",
  ended: "Book ended. Its sold tickets will appear on the next closing.",
  replacement: "Old book ended and this new book is on display at ticket 1.",
};

const EVENT_LABELS: Record<string, string> = {
  received: "Added",
  activated: "Put on display",
  sold_out: "Sold out",
  replaced: "Replaced",
  closed: "Closed",
  discarded: "Discarded",
  returned: "Returned",
  corrected: "Corrected",
};

export default async function BookPage({ params, searchParams }: PageProps<"/books/[id]">) {
  const staff = await requireStaff();
  const isOwner = can(staff, "manage_books");
  const { id } = await params;
  const { done } = await searchParams;

  const rows = await getInventory();
  const book = rows.find((r) => r.book_id === id);
  if (!book) notFound();

  const replacedBy = book.replaced_by_book_id ? rows.find((r) => r.book_id === book.replaced_by_book_id) : null;
  const ticketTypes = isOwner ? await getTicketTypes() : [];
  const supabaseForTz = await createClient();
  const { data: settings } = await supabaseForTz.from("store_settings").select("timezone").maybeSingle();
  const timeFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: settings?.timezone ?? "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  });

  let events: { id: number; event_type: string; business_date: string | null; position: number | null;
    tickets_sold: number | null; unused_tickets: number | null; reason: string | null; occurred_at: string;
    related_book_id: string | null }[] = [];
  if (isOwner) {
    const supabase = await createClient();
    const { data } = await supabase
      .from("book_events")
      .select("id, event_type, business_date, position, tickets_sold, unused_tickets, reason, occurred_at, related_book_id")
      .eq("book_id", id)
      .order("id");
    events = data ?? [];
  }

  const open = book.status === "received" || book.status === "active";

  return (
    <div className="space-y-6">
      <Link href="/books" className="text-sm text-blue-700 underline">
        ← Books
      </Link>
      {typeof done === "string" && DONE_MESSAGES[done] ? <Alert tone="success">{DONE_MESSAGES[done]}</Alert> : null}

      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="font-mono text-2xl font-bold">{bookLabel(book)}</h1>
        <span className="text-xl font-semibold">{formatCents(book.price_cents)}</span>
        <span className="rounded bg-slate-200 px-2 py-0.5 text-sm font-semibold">{STATUS_LABELS[book.status]}</span>
      </div>

      <Card>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Next ticket to sell" value={String(book.current_position)} big />
          <div>
            <dt className="text-sm text-slate-600">Tickets left</dt>
            <dd className="mt-1">
              <RemainingBar remaining={book.tickets_remaining} total={book.ticket_count} />
            </dd>
          </div>
          <Field label="Sold (finalized closings)" value={String(book.official_tickets_sold)} />
          {isOwner ? (
            <Field label="Sales (finalized closings)" value={formatCents(book.official_sales_cents ?? 0)} />
          ) : null}
          <Field label="Tickets in book" value={String(book.ticket_count)} />
          <Field label="Last official count" value={book.last_closing_date ?? "Not counted yet"} />
          {book.pending_tickets_sold > 0 ? (
            <Field label="Sold since last count (on next closing)" value={String(book.pending_tickets_sold)} />
          ) : null}
          {!open ? <Field label="Unused tickets" value={String(book.unused_tickets ?? 0)} /> : null}
        </dl>
        {book.end_reason ? <p className="mt-4 text-sm text-slate-700">Reason: {book.end_reason}</p> : null}
        {replacedBy ? (
          <p className="mt-2 text-sm">
            Replaced by{" "}
            <Link href={`/books/${replacedBy.book_id}`} className="font-mono text-blue-700 underline">
              {bookLabel(replacedBy)}
            </Link>
          </p>
        ) : null}
      </Card>

      {isOwner && book.status === "received" ? (
        <Card title="Put this book on display">
          <ActivateBookForm bookId={book.book_id} />
        </Card>
      ) : null}

      {isOwner && open ? (
        <Card title={book.status === "active" ? "End or replace this book" : "Return or discard this book"}>
          <EndBookForm
            book={{
              id: book.book_id,
              status: book.status as "received" | "active",
              ticketCount: book.ticket_count,
              priceCents: book.price_cents,
              officialPosition: book.official_position,
            }}
            ticketTypes={ticketTypes}
          />
        </Card>
      ) : null}

      {isOwner ? (
        <Card title="History">
          <ol className="space-y-3">
            {events.map((e) => (
              <li key={e.id} className="border-l-2 border-slate-300 pl-3 text-sm">
                <div className="font-semibold">
                  {EVENT_LABELS[e.event_type] ?? e.event_type}
                  <span className="ml-2 font-normal text-slate-600">
                    business date {e.business_date} · {timeFormat.format(new Date(e.occurred_at))}
                  </span>
                </div>
                <div className="text-slate-700">
                  {e.position !== null ? `Next ticket ${e.position}` : null}
                  {e.tickets_sold !== null ? ` · sold since last count ${e.tickets_sold}` : null}
                  {e.unused_tickets !== null ? ` · unused ${e.unused_tickets}` : null}
                  {e.reason ? ` · ${e.reason}` : null}
                </div>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
    </div>
  );
}

function Field({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <div>
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className={`${big ? "text-4xl" : "text-xl"} font-bold tabular-nums`}>{value}</dd>
    </div>
  );
}
