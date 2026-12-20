"use client";

import { useActionState } from "react";
import { Alert, Button, Input, Label } from "@/components/ui";
import { createCashier, type ActionState } from "./actions";

export function NewCashierForm() {
  const [state, action, pending] = useActionState<ActionState, FormData>(createCashier, {});

  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2" noValidate>
      <div className="sm:col-span-2 space-y-2">
        {state.error ? <Alert tone="error">{state.error}</Alert> : null}
        {state.ok ? <Alert tone="success">{state.ok}</Alert> : null}
      </div>
      <div>
        <Label htmlFor="displayName">Name</Label>
        <Input id="displayName" name="displayName" required maxLength={80} />
      </div>
      <div>
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" required autoComplete="off" />
      </div>
      <div>
        <Label htmlFor="password">Temporary password</Label>
        <Input id="password" name="password" type="password" required minLength={10} autoComplete="new-password" />
      </div>
      <div className="flex items-end">
        <label className="flex items-center gap-2 text-sm text-slate-800">
          <input type="checkbox" name="canSubmitClosing" className="h-4 w-4" />
          Can enter and submit daily closings
        </label>
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create cashier"}
        </Button>
      </div>
    </form>
  );
}
