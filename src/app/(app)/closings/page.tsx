import Link from "next/link";
import { Card } from "@/components/ui";
import { requireOwnerPage } from "@/lib/auth";
import { CLOSING_STATUS_LABELS } from "@/lib/closing";
import { formatCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";

type Row = {
  id: string;
  business_date: string;
  period_start_date: string;
  status: keyof typeof CLOSING_STATUS_LABELS;
  is_backdated: boolean;
  total_tickets: number | null;
  total_sales_cents: number | null;
  finalized_at: string | null;
};

export default async function ClosingsPage() {
  await requireOwnerPage();
  const supabase = await createClient();
  const { data } = await supabase
    .from("closings")
    .select("id, business_date, period_start_date, status, is_backdated, total_tickets, total_sales_cents, finalized_at")
    .order("business_date", { ascending: false })
    .limit(90);
  const rows = (data ?? []) as Row[];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Closing history</h1>
        <Link
          href="/closing"
          className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
        >
          Go to tonight&apos;s closing
        </Link>
      </div>
      <Card>
        {rows.length === 0 ? (
          <p className="text-slate-600">No closings yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 pr-3 font-medium">Business date</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Tickets</th>
                  <th className="py-2 pr-3 font-medium">Sales</th>
                  <th className="py-2 pr-3 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3 font-medium">
                      <Link className="text-blue-700 underline" href={`/closing?date=${r.business_date}`}>
                        {r.business_date}
                      </Link>
                    </td>
                    <td className="py-2 pr-3">{CLOSING_STATUS_LABELS[r.status]}</td>
                    <td className="py-2 pr-3 tabular-nums">{r.total_tickets ?? "—"}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {r.total_sales_cents == null ? "—" : formatCents(r.total_sales_cents)}
                    </td>
                    <td className="py-2 pr-3 text-slate-600">
                      {[
                        r.period_start_date !== r.business_date
                          ? `Covers ${r.period_start_date} to ${r.business_date}`
                          : null,
                        r.is_backdated ? "Entered late" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </td>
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
