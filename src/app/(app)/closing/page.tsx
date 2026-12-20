import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert } from "@/components/ui";
import { requireStaff } from "@/lib/auth";
import { CLOSING_STATUS_LABELS, type ClosingSheet } from "@/lib/closing";
import { friendlyDbError } from "@/lib/db-errors";
import { formatCents } from "@/lib/money";
import { can } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { ClosingForm } from "./closing-form";

const DONE: Record<string, string> = {
  saved: "Draft saved. Nothing is official until the owner finalizes it.",
  submitted: "Closing submitted. The owner will review and finalize it.",
  finalized: "Closing finalized. These numbers are now official.",
  reopened: "Closing sent back to draft. Fix the numbers and submit again.",
};

function one(v: string | string[] | undefined) {
  return Array.isArray(v) ? v[0] : v;
}

export default async function ClosingPage({ searchParams }: PageProps<"/closing">) {
  const staff = await requireStaff();
  if (!can(staff, "enter_closing")) redirect("/?denied=1");
  const isOwner = staff.role === "owner";

  const params = await searchParams;
  const rawDate = one(params.date);
  // Only the owner works on dates other than the default one.
  const date = isOwner && rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  const done = one(params.done);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("closing_sheet", { p_business_date: date });
  if (error) {
    return <Alert tone="error">{friendlyDbError(error)}</Alert>;
  }
  const sheet = data as ClosingSheet;
  const status = sheet.closing?.status;
  const isPeriod = sheet.closing && sheet.closing.period_start_date !== sheet.business_date;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Daily closing</h1>
          <p className="text-slate-700">
            Business date <strong className="text-lg">{sheet.business_date}</strong>
            {isPeriod ? ` (covers ${sheet.closing!.period_start_date} to ${sheet.business_date})` : null}
            {sheet.business_date === sheet.today ? " · today" : null}
          </p>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-sm font-semibold ${
            status === "finalized"
              ? "bg-green-100 text-green-900"
              : status === "submitted"
                ? "bg-amber-100 text-amber-900"
                : status === "draft"
                  ? "bg-slate-200 text-slate-800"
                  : "bg-blue-100 text-blue-900"
          }`}
        >
          {status ? CLOSING_STATUS_LABELS[status] : "Not started"}
        </span>
      </div>

      {done && DONE[done] ? <Alert tone="success">{DONE[done]}</Alert> : null}

      {sheet.blocked ? (
        <Alert tone="error">{sheet.blocked}</Alert>
      ) : (
        <>
          {sheet.gap ? (
            <Alert tone="error">
              No closing was recorded for {sheet.gap.from}
              {sheet.gap.to !== sheet.gap.from ? ` to ${sheet.gap.to}` : ""}.{" "}
              {isOwner ? (
                <>
                  Either{" "}
                  <Link className="font-semibold underline" href={`/closing?date=${sheet.gap.from}`}>
                    enter {sheet.gap.from} first
                  </Link>{" "}
                  using that night&apos;s counts, or tick the box below to record one closing for the whole period.
                </>
              ) : (
                "Ask the owner to record the missed date before tonight's closing."
              )}
            </Alert>
          ) : null}

          {status === "finalized" && isOwner && sheet.closing ? (
            <p className="text-slate-700">
              Official totals: <strong>{sheet.closing.total_tickets}</strong> tickets,{" "}
              <strong>{formatCents(sheet.closing.total_sales_cents ?? 0)}</strong>.
            </p>
          ) : null}

          {!sheet.gap || isOwner ? (
            sheet.lines.length === 0 ? (
              <Alert tone="info">No books were on display on this date.</Alert>
            ) : (
              <ClosingForm
                key={`${sheet.business_date}-${sheet.closing?.version ?? 0}-${status ?? "new"}`}
                sheet={sheet}
                canFinalize={can(staff, "finalize_closing")}
              />
            )
          ) : null}
        </>
      )}

      <p className="text-sm text-slate-600">
        Type the <strong>next ticket to sell</strong> in each book, as you see it now. If the next ticket is 13,
        tickets 1–12 are gone. A sold-out book of 50 is 51. Sold is worked out from the last official count, so
        earlier days are never counted twice.
      </p>
    </div>
  );
}
