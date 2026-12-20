import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { signOut } from "@/app/login/actions";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const staff = await requireStaff();

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <nav aria-label="Main" className="flex items-center gap-4 text-sm font-medium">
            <Link href="/" className="text-base font-bold text-slate-900">
              Lottery Inventory
            </Link>
            {can(staff, "enter_closing") ? (
              <Link href="/closing" className="text-slate-700 hover:text-blue-700">
                Closing
              </Link>
            ) : null}
            <Link href="/books" className="text-slate-700 hover:text-blue-700">
              Books
            </Link>
            {staff.role === "owner" ? (
              <Link href="/closings" className="text-slate-700 hover:text-blue-700">
                History
              </Link>
            ) : null}
            {can(staff, "manage_staff") ? (
              <Link href="/staff" className="text-slate-700 hover:text-blue-700">
                Staff
              </Link>
            ) : null}
          </nav>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-slate-700">
              {staff.displayName}{" "}
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold uppercase text-slate-600">
                {staff.role}
              </span>
            </span>
            <form action={signOut}>
              <button type="submit" className="text-slate-700 underline hover:text-blue-700">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{children}</main>
    </div>
  );
}
