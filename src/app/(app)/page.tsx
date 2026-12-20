import { Alert, Card } from "@/components/ui";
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

      <Alert tone="info">
        Book management and the daily closing screen are being built next (Phases 3 and 4).
      </Alert>
    </div>
  );
}
