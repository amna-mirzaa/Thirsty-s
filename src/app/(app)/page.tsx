import Link from "next/link";
import { Alert, Card } from "@/components/ui";
import { CLOSING_STATUS_LABELS } from "@/lib/closing";
import { requireStaff } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const staff = await requireStaff();
  const { denied } = await searchParams;
  const supabase = await createClient();

  const [{ data: settings }, { data: businessDate }, { count: activeBooks }] = await Promise.all([
    supabase.from("store_settings").select("store_name, timezone").maybeSingle(),
    supabase.rpc("store_business_date"),
    supabase.from("books").select("id", { count: "exact", head: true }).eq("status", "active"),
  ]);
  const canClose = can(staff, "enter_closing");
  const { data: sheet } = canClose ? await supabase.rpc("closing_sheet", { p_business_date: null }) : { data: null };
  const s = sheet as { business_date: string; blocked: string | null; gap: unknown; closing: { status: keyof typeof CLOSING_STATUS_LABELS } | null } | null;

  return (
    <div className="space-y-6">
      {denied ? <Alert tone="error">That page is for the store owner only.</Alert> : null}
      <div>
        <h1 className="text-2xl font-bold">{settings?.store_name ?? "Store"}</h1>
        <p className="text-slate-600">
          Business date: <strong>{typeof businessDate === "string" ? businessDate : "unknown"}</strong>
          {settings?.timezone ? ` (${settings.timezone})` : null}
        </p>
      </div>

      <Card title="Today">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-slate-600">Active books</dt>
            <dd className="text-3xl font-bold tabular-nums">{activeBooks ?? 0}</dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">Your access</dt>
            <dd className="text-base">
              {staff.role === "owner"
                ? "Owner: full access"
                : can(staff, "enter_closing")
                  ? "Cashier: can enter closings"
                  : "Cashier: view only"}
            </dd>
          </div>
        </dl>
      </Card>

      {s ? (
        <Card title="Closing">
          <p className="mb-3 text-slate-700">
            Next closing to do: <strong>{s.business_date}</strong> ·{" "}
            {s.closing ? CLOSING_STATUS_LABELS[s.closing.status] : "Not started"}
          </p>
          {s.blocked ? <Alert tone="error">{s.blocked}</Alert> : null}
          {s.gap ? <Alert tone="error">A closing date was missed. The owner needs to record it.</Alert> : null}
          <Link
            href="/closing"
            className="mt-3 inline-block rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
          >
            Open closing
          </Link>
        </Card>
      ) : null}
    </div>
  );
}
