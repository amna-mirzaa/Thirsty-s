import Link from "next/link";
import { Card } from "@/components/ui";
import { RemainingBar } from "@/components/remaining-bar";
import { requireStaff } from "@/lib/auth";
import { bookLabel, getInventory, STATUS_LABELS, type InventoryRow } from "@/lib/inventory";
import { formatCents } from "@/lib/money";
import { can } from "@/lib/permissions";

function byPriceThenLabel(a: InventoryRow, b: InventoryRow) {
  return b.price_cents - a.price_cents || bookLabel(a).localeCompare(bookLabel(b));
}

export default async function BooksPage() {
  const staff = await requireStaff();
  const isOwner = can(staff, "manage_books");
  const rows = await getInventory();

  const active = rows.filter((r) => r.status === "active").sort(byPriceThenLabel);
  const received = rows.filter((r) => r.status === "received").sort(byPriceThenLabel);
  const ended = rows
    .filter((r) => r.status !== "active" && r.status !== "received")
    .sort((a, b) => (b.ended_business_date ?? "").localeCompare(a.ended_business_date ?? ""))
    .slice(0, 25);

  const ticketsOnDisplay = active.reduce((n, r) => n + r.tickets_remaining, 0);
  const valueOnHand = [...active, ...received].reduce((n, r) => n + (r.value_remaining_cents ?? 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Books</h1>
        {isOwner ? (
          <Link
            href="/books/new"
            className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
          >
            + Add book
          </Link>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="On display" value={String(active.length)} />
        <Stat label="In back" value={String(received.length)} />
        <Stat label="Tickets left on display" value={String(ticketsOnDisplay)} />
        {isOwner ? <Stat label="Value on hand" value={formatCents(valueOnHand)} /> : null}
      </dl>

      <Card title="On display">
        {active.length === 0 ? (
          <p className="text-slate-600">No books on display yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 pr-3 font-medium">Book</th>
                  <th className="py-2 pr-3 font-medium">Price</th>
                  <th className="py-2 pr-3 font-medium">Next ticket</th>
                  <th className="py-2 pr-3 font-medium">Left</th>
                  <th className="hidden py-2 pr-3 font-medium sm:table-cell">Last official count</th>
                  {isOwner ? <th className="py-2 font-medium text-right">Value left</th> : null}
                </tr>
              </thead>
              <tbody>
                {active.map((r) => (
                  <tr key={r.book_id} className="border-b border-slate-100">
                    <td className="py-2 pr-3">
                      <Link href={`/books/${r.book_id}`} className="whitespace-nowrap font-mono font-semibold text-blue-700 underline">
                        {bookLabel(r)}
                      </Link>
                    </td>
                    <td className="py-2 pr-3 font-semibold">{formatCents(r.price_cents)}</td>
                    <td className="py-2 pr-3 text-lg font-bold tabular-nums">{r.current_position}</td>
                    <td className="py-2 pr-3">
                      <RemainingBar remaining={r.tickets_remaining} total={r.ticket_count} />
                    </td>
                    <td className="hidden py-2 pr-3 text-slate-600 sm:table-cell">{r.last_closing_date ?? "Not counted yet"}</td>
                    {isOwner ? (
                      <td className="py-2 text-right tabular-nums">{formatCents(r.value_remaining_cents ?? 0)}</td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-slate-500">
          &ldquo;Next ticket&rdquo; is the next ticket number to sell, from the last finalized closing. A sold-out
          50-ticket book shows 51.
        </p>
      </Card>

      <Card title="In back (not on display)">
        {received.length === 0 ? (
          <p className="text-slate-600">No books waiting.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {received.map((r) => (
              <li key={r.book_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <Link href={`/books/${r.book_id}`} className="whitespace-nowrap font-mono font-semibold text-blue-700 underline">
                  {bookLabel(r)}
                </Link>
                <span>
                  {formatCents(r.price_cents)} · {r.ticket_count} tickets
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Recently ended">
        {ended.length === 0 ? (
          <p className="text-slate-600">No ended books yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 pr-3 font-medium">Book</th>
                  <th className="py-2 pr-3 font-medium">Price</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="hidden py-2 pr-3 font-medium sm:table-cell">Ended</th>
                  <th className="py-2 pr-3 font-medium">Final</th>
                  <th className="py-2 font-medium">Unused</th>
                </tr>
              </thead>
              <tbody>
                {ended.map((r) => (
                  <tr key={r.book_id} className="border-b border-slate-100">
                    <td className="py-2 pr-3">
                      <Link href={`/books/${r.book_id}`} className="whitespace-nowrap font-mono text-blue-700 underline">
                        {bookLabel(r)}
                      </Link>
                    </td>
                    <td className="py-2 pr-3">{formatCents(r.price_cents)}</td>
                    <td className="py-2 pr-3">{STATUS_LABELS[r.status]}</td>
                    <td className="hidden py-2 pr-3 sm:table-cell">{r.ended_business_date}</td>
                    <td className="py-2 pr-3 tabular-nums">{r.current_position}</td>
                    <td className="py-2 tabular-nums">{r.unused_tickets ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="text-2xl font-bold tabular-nums">{value}</dd>
    </div>
  );
}
