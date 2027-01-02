import type { Metadata } from "next";
import { requireCompany } from "@/server/session";
import { CompanyFields } from "@/ui/company-fields";
import { ActionForm, Submit } from "@/ui/form";
import { deleteAccount, saveCompany, signOut } from "./actions";

export const metadata: Metadata = { title: "Settings" };

export default async function Settings() {
  const co = await requireCompany();
  return (
    <div className="stack" style={{ "--gap": "var(--s6)" } as React.CSSProperties}>
      <h1>Settings</h1>
      <section className="stack">
        <h2>Your company</h2>
        <ActionForm action={saveCompany}>
          <CompanyFields company={co} />
          <label className="check">
            <input type="checkbox" name="autoSend" defaultChecked={co.autoSend} />
            <span>
              <span className="strong">Send the first three requests without asking me</span>
              <br />
              <span className="muted small">
                The closeout packet, the release request and the follow-up go out on their dates. Overdue notices and final
                requests always wait for your approval.
              </span>
            </span>
          </label>
          <div><Submit>Save settings</Submit></div>
        </ActionForm>
      </section>
      <section className="stack">
        <h2>Your data</h2>
        <p>Download every job, invoice and payment as a spreadsheet.</p>
        <p><a className="btn quiet" href="/export" download>Download my data</a></p>
      </section>
      <section className="stack">
        <h2>Account</h2>
        <p>You&apos;re signed in as {co.replyToEmail}.</p>
        <ActionForm action={signOut} className=""><Submit className="btn quiet">Sign out</Submit></ActionForm>
        <ActionForm
          action={deleteAccount}
          className=""
          confirm="Delete your account and every job, file and message in it? This can't be undone."
        >
          <Submit className="btn danger">Delete my account</Submit>
        </ActionForm>
      </section>
    </div>
  );
}
