"use client";

import { useActionState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** What every form action returns. Redirecting actions never return. */
export type FormState = { error?: string; ok?: string } | null;
export type FormAction = (prev: FormState, data: FormData) => Promise<FormState>;

/** A form that shows the action's result above its fields. */
export function ActionForm({
  action,
  children,
  className = "form",
  confirm,
}: {
  action: FormAction;
  children: ReactNode;
  className?: string;
  /** Asks this question before submitting. Use for anything that deletes. */
  confirm?: string;
}) {
  const [state, run] = useActionState(action, null);
  return (
    <form
      action={run}
      className={className}
      onSubmit={confirm ? (e) => window.confirm(confirm) || e.preventDefault() : undefined}
    >
      <div aria-live="polite" className={state ? undefined : "visually-hidden"}>
        {state?.error && <p className="note stop">{state.error}</p>}
        {state?.ok && <p className="note good">{state.ok}</p>}
      </div>
      {children}
    </form>
  );
}

export function Submit({
  children,
  className = "btn",
  name,
  value,
  busy = "Working…",
}: {
  children: ReactNode;
  className?: string;
  name?: string;
  value?: string;
  busy?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} name={name} value={value}>
      {pending ? busy : children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
