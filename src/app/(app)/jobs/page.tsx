import { and, eq, inArray } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { chaseMessage } from "@/db/schema";
import { CHASE_STEPS } from "@/domain/chase";
import { claimDates, CLAIM_NAMES } from "@/domain/timing";
import { daysBetween, formatDate, todayIn } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { listJobs, type JobRow } from "@/server/jobs";
import { requireCompany } from "@/server/session";
import { StepTag } from "@/ui/job-bits";
import s from "./jobs.module.css";

export const metadata: Metadata = { title: "Jobs" };

const URGENT_DAYS = 30;

export default async function Jobs() {
  const co = await requireCompany();
  const db = getDb();
  const today = todayIn(co.timezone);
  const [jobs, waiting] = await Promise.all([
    listJobs(db, co.id),
    db
      .select()
      .from(chaseMessage)
      .where(and(eq(chaseMessage.companyId, co.id), inArray(chaseMessage.status, ["draft", "failed", "unknown"]))),
  ]);

  if (!jobs.length) {
    return (
      <div className="stack">
        <h1>Which job is holding your money?</h1>
        <p>Start with the oldest one. You need the GC&apos;s name, the state, and how much they&apos;re holding.</p>
        <div className="row">
          <Link className="btn" href="/jobs/new">Add a job</Link>
          <Link className="btn quiet" href="/import">Import a spreadsheet</Link>
          <Link className="btn quiet" href="/accounting">Connect QuickBooks</Link>
        </div>
      </div>
    );
  }

  const open = jobs.filter((j) => j.status === "owed" || j.status === "working");
  const done = jobs.filter((j) => j.status === "paid" || j.status === "closed");
  const held = open.reduce((n, j) => n + j.outstandingCents, 0);
  const received = jobs.reduce((n, j) => n + j.releasedCents, 0);
  const finished = open.filter((j) => j.status === "owed");
  const deadlines = finished
    .filter((j) => j.outstandingCents > 0)
    .flatMap((j) => claimDates(j.timing).map((d) => ({ j, d, left: daysBetween(today, d.on) })))
    .filter(({ left }) => left >= 0 && left <= URGENT_DAYS)
    .sort((a, b) => a.left - b.left);
  const byId = new Map(jobs.map((j) => [j.job.id, j]));

  return (
    <div className="stack" style={{ "--gap": "var(--s6)" } as React.CSSProperties}>
      <div className="row between">
        <h1>Jobs</h1>
        <Link className="btn" href="/jobs/new">Add a job</Link>
      </div>

      <section className={s.total} aria-label="Totals">
        <div>
          <p>Retainage still held</p>
          <p className={s.held}>{formatMoney(held)}</p>
        </div>
        <p>
          {formatMoney(finished.reduce((n, j) => n + j.outstandingCents, 0))} of it is on {finished.length} finished{" "}
          {finished.length === 1 ? "job" : "jobs"}.
          <br />
          {formatMoney(received)} received so far.
        </p>
      </section>

      {(waiting.length > 0 || deadlines.length > 0) && (
        <section className="stack">
          <h2>Needs you</h2>
          <ul className={s.todo}>
            {deadlines.map(({ j, d, left }) => (
              <li key={j.job.id + d.kind} className={s.urgent}>
                <span>
                  <span className="strong">{CLAIM_NAMES[d.kind]} deadline in {left} {left === 1 ? "day" : "days"}</span>
                  <br />
                  {j.job.name}, {formatDate(d.on)} by our reading. Confirm it with an attorney.
                </span>
                <Link className="btn slim quiet" href={`/jobs/${j.job.id}`}>Open job</Link>
              </li>
            ))}
            {waiting.map((m) => {
              const j = byId.get(m.projectId)!;
              return (
                <li key={m.id}>
                  <span>
                    <StepTag step={m.step}>{CHASE_STEPS[m.step].name}</StepTag>{" "}
                    <span className="strong">{m.status === "draft" ? "is ready to send" : m.status === "failed" ? "couldn't be sent" : "may not have been sent"}</span>
                    <br />
                    {j.job.name}, {formatMoney(j.outstandingCents)} held by {j.gc.name}
                  </span>
                  <Link className="btn slim" href={`/jobs/${m.projectId}#request`}>{m.status === "draft" ? "Review and send" : m.status === "failed" ? "Fix it" : "Check it"}</Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {open.length > 0 && <JobTable rows={open} today={today} caption="Open jobs, oldest first" />}
      {done.length > 0 && (
        <details className={s.fold}>
          <summary>Paid and closed jobs ({done.length})</summary>
          <JobTable rows={done} today={today} caption="Paid and closed jobs" />
        </details>
      )}
    </div>
  );
}

function JobTable({ rows, today, caption }: { rows: JobRow[]; today: string; caption: string }) {
  return (
    <div className="table-scroll">
      <table className={s.jobs}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th>Job</th>
            <th>GC</th>
            <th>Finished</th>
            <th>Chase</th>
            <th className="num">Still held</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.job.id}>
              <td><Link className="strong" href={`/jobs/${r.job.id}`}>{r.job.name}</Link></td>
              <td>{r.gc.name}</td>
              <td>
                {r.job.completedOn ? `${formatDate(r.job.completedOn)} (${daysBetween(r.job.completedOn, today)} days)` : "Still working"}
              </td>
              <td>{chaseLabel(r)}</td>
              <td className="num strong">{formatMoney(r.outstandingCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function chaseLabel(r: JobRow) {
  if (r.status === "paid") return <span className="tag paid">Paid</span>;
  if (r.status === "closed") return "Closed";
  if (r.job.chaseState === "on") return r.job.promisedOn ? `Promised ${formatDate(r.job.promisedOn)}` : "On";
  return r.job.chaseState === "paused" ? "Paused" : "Not started";
}
