import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCompany, getUser } from "@/server/session";
import { CompanyFields } from "@/ui/company-fields";
import { ActionForm, Submit } from "@/ui/form";
import { createCompany } from "./actions";

export const metadata: Metadata = { title: "Set up your company" };

export default async function Welcome() {
  const user = await getUser();
  if (!user) redirect("/sign-in");
  if (await getCompany()) redirect("/jobs");
  return (
    <div className="stack">
      <h1>Who should the requests come from?</h1>
      <p>Your general contractors will see these details. Replies go to {user.email}.</p>
      <ActionForm action={createCompany}>
        <CompanyFields />
        <label className="check">
          <input type="checkbox" name="agree" required />
          <span>
            I agree to the <Link href="/terms">terms</Link> and <Link href="/privacy">privacy policy</Link>. I understand
            TenPercent isn&apos;t a law firm and doesn&apos;t file liens.
          </span>
        </label>
        <div><Submit>Save and add a job</Submit></div>
      </ActionForm>
    </div>
  );
}
