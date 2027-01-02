import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TRIAL_DAYS } from "@/domain/plans";
import { getUser } from "@/server/session";
import { ActionForm, Field, Submit } from "@/ui/form";
import { requestLink } from "./actions";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getUser()) redirect("/jobs");
  const { error } = await searchParams;
  return (
    <div className="stack">
      <h1>Sign in or start your free trial</h1>
      <p>Enter your work email and we&apos;ll send you a link. There&apos;s no password. New accounts get {TRIAL_DAYS} days free, with no card.</p>
      {error && <p className="note warn">That link has expired or was already used. Ask for a new one below.</p>}
      <ActionForm action={requestLink}>
        <Field label="Work email" hint="General contractors will reply to this address.">
          <input name="email" type="email" autoComplete="email" required />
        </Field>
        <div><Submit busy="Sending…">Email me a link</Submit></div>
      </ActionForm>
    </div>
  );
}
