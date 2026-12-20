import { Card } from "@/components/ui";
import { requireOwnerPage } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { setCashierFlag } from "./actions";
import { NewCashierForm } from "./new-cashier-form";

function FlagButton({ id, field, value, label }: { id: string; field: string; value: boolean; label: string }) {
  return (
    <form action={setCashierFlag}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="field" value={field} />
      <input type="hidden" name="value" value={String(value)} />
      <button type="submit" className="text-sm font-medium text-blue-700 underline hover:text-blue-900">
        {label}
      </button>
    </form>
  );
}

export default async function StaffPage() {
  await requireOwnerPage();
  const supabase = await createClient();
  const { data: staff, error } = await supabase
    .from("profiles")
    .select("id, display_name, role, is_active, can_submit_closing, created_at")
    .order("role")
    .order("display_name");

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Staff</h1>

      <Card title="Accounts">
        {error ? (
          <p className="text-red-700">Could not load staff.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 pr-4 font-medium">Name</th>
                  <th className="py-2 pr-4 font-medium">Role</th>
                  <th className="py-2 pr-4 font-medium">Access</th>
                  <th className="py-2 pr-4 font-medium">Closings</th>
                  <th className="py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(staff ?? []).map((p) => (
                  <tr key={p.id} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-4 font-medium">{p.display_name}</td>
                    <td className="py-2 pr-4 capitalize">{p.role}</td>
                    <td className="py-2 pr-4">{p.is_active ? "Active" : "Disabled"}</td>
                    <td className="py-2 pr-4">{p.can_submit_closing ? "Can submit" : "No"}</td>
                    <td className="py-2">
                      {p.role === "cashier" ? (
                        <div className="flex flex-wrap gap-3">
                          <FlagButton
                            id={p.id}
                            field="is_active"
                            value={!p.is_active}
                            label={p.is_active ? "Disable" : "Enable"}
                          />
                          <FlagButton
                            id={p.id}
                            field="can_submit_closing"
                            value={!p.can_submit_closing}
                            label={p.can_submit_closing ? "Remove closing access" : "Allow closings"}
                          />
                        </div>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Add a cashier">
        <NewCashierForm />
      </Card>
    </div>
  );
}
