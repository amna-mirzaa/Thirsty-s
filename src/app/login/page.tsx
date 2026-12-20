import { redirect } from "next/navigation";
import { Alert, Card } from "@/components/ui";
import { getStaff } from "@/lib/auth";
import { LoginForm } from "./login-form";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getStaff()) redirect("/");
  const { reason } = await searchParams;

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-4 py-12">
      <h1 className="mb-6 text-center text-2xl font-bold">Lottery Inventory</h1>
      <Card>
        {reason === "signed-out" ? (
          <div className="mb-4">
            <Alert tone="info">Please sign in to continue.</Alert>
          </div>
        ) : null}
        <LoginForm />
      </Card>
      <p className="mt-4 text-center text-sm text-slate-600">
        Accounts are created by the store owner.
      </p>
    </main>
  );
}
