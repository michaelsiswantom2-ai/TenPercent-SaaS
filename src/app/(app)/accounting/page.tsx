import type { Metadata } from "next";
import Link from "next/link";
import { allStateRules } from "@/data/states";
import { getDb } from "@/db";
import type { ExternalInvoice } from "@/db/schema";
import { features } from "@/lib/env";
import { formatMoney } from "@/lib/money";
import { getConnection, jobLabel, jobsToReview } from "@/server/accounting/sync";
import { listJobs } from "@/server/jobs";
import { requireCompany } from "@/server/session";
import { ActionForm, Field, Submit } from "@/ui/form";
import { disconnectQuickBooks, ignoreFoundJob, matchJob, syncNow } from "./actions";

export const metadata: Metadata = { title: "QuickBooks" };
export const maxDuration = 60;

const RESULTS: Record<string, { tone: string; text: string }> = {
  connected: { tone: "good", text: "QuickBooks is connected. The first sync is running; reload in a minute to see what we found." },
  cancelled: { tone: "warn", text: "You didn't finish connecting QuickBooks." },
  expired: { tone: "warn", text: "That sign-in took too long. Try connecting again." },
  failed: { tone: "stop", text: "We couldn't connect to QuickBooks. Try again." },
};

const FOUND_BY: Record<ExternalInvoice["basis"], string> = {
  retainage_line: "A retainage line on the invoice",
  short_paid: "Paid short by about the usual retainage",
  release_invoice: "An invoice billing the retainage",
};

export default async function AccountingPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const co = await requireCompany();
  const { result } = await searchParams;

  if (!features().quickbooks) {
    return (
      <div className="stack">
        <h1>QuickBooks</h1>
        <p>
          QuickBooks isn&apos;t available yet. You can <Link href="/import">import your invoices from a CSV file</Link>{" "}
          instead.
        </p>
      </div>
    );
  }

  const db = getDb();
  const conn = await getConnection(db, co.id);
  const notice = typeof result === "string" ? RESULTS[result] : undefined;
  const found = conn ? await jobsToReview(db, conn) : [];
  const jobs = found.length ? await listJobs(db, co.id) : [];
  const disconnectForm = (
    <ActionForm action={disconnectQuickBooks} className="stack" confirm="Disconnect QuickBooks? Jobs already imported stay.">
      <Submit className="btn danger slim">Disconnect</Submit>
    </ActionForm>
  );

  return (
    <div className="stack">
      <h1>QuickBooks</h1>
      {notice && <p className={`note ${notice.tone}`}>{notice.text}</p>}

      {!conn && (
        <>
          <p>Connect QuickBooks Online and we&apos;ll find the invoices where retainage is being held. We never change your books.</p>
          <p>
            <a className="btn" href="/api/quickbooks/connect">Connect QuickBooks</a>
          </p>
        </>
      )}

      {conn?.status === "needs_reconnect" && (
        <>
          <p className="note stop">{conn.lastError}</p>
          <div className="row">
            <a className="btn" href="/api/quickbooks/connect">Reconnect QuickBooks</a>
            {disconnectForm}
          </div>
        </>
      )}

      {conn?.status === "connected" && (
        <>
          <p>
            Connected to <span className="strong">{conn.externalCompanyName ?? "your QuickBooks company"}</span>.{" "}
            <span className="muted">
              {conn.lastSyncAt
                ? `Last synced ${new Intl.DateTimeFormat("en-US", { timeZone: co.timezone, dateStyle: "medium", timeStyle: "short" }).format(conn.lastSyncAt)}.`
                : "Not synced yet."}
            </span>
          </p>
          {conn.lastError && <p className="note warn">{conn.lastError}</p>}
          <div className="row">
            <ActionForm action={syncNow} className="stack">
              <Submit busy="Syncing…">Sync now</Submit>
            </ActionForm>
            {disconnectForm}
          </div>
        </>
      )}

      {found.length > 0 && (
        <>
          <h2>Jobs to review</h2>
          <p className="muted">We found retainage on these. Match each one to a job so we can keep track of it.</p>
          {found.map(({ job, invoiceCount, retainedCents, bases }) => (
            <section key={job.id} className="stack">
              <hr />
              <h3>{jobLabel(job)}</h3>
              <p>
                <span className="strong">{formatMoney(retainedCents)}</span> retained on {invoiceCount} invoice
                {invoiceCount === 1 ? "" : "s"}.{" "}
                <span className="muted">How we found it: {bases.map((b) => FOUND_BY[b].toLowerCase()).join("; ")}.</span>
              </p>
              <ActionForm action={matchJob}>
                <input type="hidden" name="externalJobId" value={job.id} />
                <Field label="Match to">
                  <select name="projectId" defaultValue="">
                    <option value="">A new job (fill in below)</option>
                    {jobs.map((row) => (
                      <option key={row.job.id} value={row.job.id}>
                        {row.gc.name}: {row.job.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="pair">
                  <Field label="Job name">
                    <input name="name" defaultValue={job.jobName ?? job.customerName} maxLength={200} />
                  </Field>
                  <Field label="State where the job is">
                    <select name="state" defaultValue="">
                      <option value="">Choose a state</option>
                      {allStateRules().map((s) => (
                        <option key={s.code} value={s.code}>{s.name}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Type of job">
                    <select name="sector" defaultValue="private">
                      <option value="private">Private</option>
                      <option value="public">Public</option>
                    </select>
                  </Field>
                  <Field label="Day your work finished (optional)">
                    <input type="date" name="completedOn" />
                  </Field>
                </div>
                <div>
                  <Submit>Save</Submit>
                </div>
              </ActionForm>
              <ActionForm action={ignoreFoundJob} className="stack">
                <input type="hidden" name="externalJobId" value={job.id} />
                <div>
                  <Submit className="btn quiet slim">Ignore this job</Submit>
                </div>
              </ActionForm>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
