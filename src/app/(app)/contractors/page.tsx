import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { contractor } from "@/db/schema";
import { daysBetween, todayIn } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { saveContractor } from "@/server/job-actions";
import { listJobs, type JobRow } from "@/server/jobs";
import { requireCompany } from "@/server/session";
import { ActionForm, Field, Submit } from "@/ui/form";
import s from "../jobs/jobs.module.css";

export const metadata: Metadata = { title: "General contractors" };

const AGES = [
  { label: "Still working", test: (d: number | null) => d === null },
  { label: "0 to 60 days", test: (d: number | null) => d !== null && d <= 60 },
  { label: "61 to 120", test: (d: number | null) => d !== null && d > 60 && d <= 120 },
  { label: "Over 120", test: (d: number | null) => d !== null && d > 120 },
];

export default async function Contractors() {
  const co = await requireCompany();
  const db = getDb();
  const today = todayIn(co.timezone);
  const [gcs, jobs] = await Promise.all([
    db.select().from(contractor).where(eq(contractor.companyId, co.id)),
    listJobs(db, co.id),
  ]);
  const rows = gcs
    .map((gc) => {
      const mine = jobs.filter((j) => j.gc.id === gc.id);
      const open = mine.filter((j) => j.status === "owed" || j.status === "working");
      const age = (j: JobRow) => (j.job.completedOn ? daysBetween(j.job.completedOn, today) : null);
      const waits = mine
        .filter((j) => j.status === "paid" && j.job.completedOn && j.lastReleaseOn)
        .map((j) => daysBetween(j.job.completedOn!, j.lastReleaseOn!));
      return {
        gc,
        held: open.reduce((n, j) => n + j.outstandingCents, 0),
        ages: AGES.map((a) => open.filter((j) => a.test(age(j))).reduce((n, j) => n + j.outstandingCents, 0)),
        wait: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null,
      };
    })
    .sort((a, b) => b.held - a.held);

  if (!rows.length) {
    return (
      <div className="stack">
        <h1>General contractors</h1>
        <p>Each GC you add a job for shows up here, with everything they&apos;re holding across all your jobs.</p>
        <p><Link className="btn" href="/jobs/new">Add a job</Link></p>
      </div>
    );
  }
  return (
    <div className="stack" style={{ "--gap": "var(--s5)" } as React.CSSProperties}>
      <h1>General contractors</h1>
      <p>What each one is holding, by how long ago your work finished.</p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>GC</th>
              {AGES.map((a) => <th key={a.label} className="num">{a.label}</th>)}
              <th className="num">Total held</th>
              <th className="num">Usually pays in</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.gc.id}>
                <td className="strong">{r.gc.name}</td>
                {r.ages.map((n, i) => <td key={AGES[i].label} className="num">{n ? formatMoney(n) : ""}</td>)}
                <td className="num strong">{formatMoney(r.held)}</td>
                <td className="num">{r.wait === null ? "No history yet" : `${r.wait} days`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className="stack">
        <h2>Contacts</h2>
        {rows.map((r) => (
          <details key={r.gc.id} className={s.fold}>
            <summary>{r.gc.name}{r.gc.contactEmail ? `: ${r.gc.contactEmail}` : ": no email yet"}</summary>
            <ActionForm action={saveContractor.bind(null, r.gc.id)}>
              <div className="pair">
                <Field label="Contact name"><input name="contactName" maxLength={120} defaultValue={r.gc.contactName ?? ""} /></Field>
                <Field label="Email"><input name="contactEmail" type="email" defaultValue={r.gc.contactEmail ?? ""} /></Field>
              </div>
              <div><Submit className="btn quiet">Save contact</Submit></div>
            </ActionForm>
          </details>
        ))}
      </section>
    </div>
  );
}
