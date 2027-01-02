import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getStateRule, stateSlug } from "@/data/states";
import { US_STATES } from "@/data/us-states";
import { getDb } from "@/db";
import type { ChaseMessage } from "@/db/schema";
import { CHASE_STEPS, plannedDates, projectSchedule } from "@/domain/chase";
import { accruedInterest } from "@/domain/timing";
import { daysBetween, formatDate, todayIn } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { chaseBlocker, pastSteps, UNRESOLVED } from "@/server/chase";
import * as act from "@/server/job-actions";
import { getJob, getJobDetail } from "@/server/jobs";
import { requireCompany } from "@/server/session";
import { ActionForm, Field, Submit } from "@/ui/form";
import { HeldBar, StepTag } from "@/ui/job-bits";
import s from "../jobs.module.css";

export const metadata: Metadata = { title: "Job" };

const STATUS: Record<ChaseMessage["status"], string> = {
  draft: "Ready for you",
  approved: "Goes out on the next daily run",
  sending: "Sending",
  sent: "Sent",
  failed: "Couldn't be sent",
  unknown: "May not have been sent",
  skipped: "Skipped",
  cancelled: "Withdrawn",
};

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const co = await requireCompany();
  const { id } = await params;
  const db = getDb();
  const row = await getJob(db, co.id, id);
  if (!row) notFound();
  const d = await getJobDetail(db, co.id, id);
  const { job, gc, timing, to } = row;
  const today = todayIn(co.timezone);
  const rule = getStateRule(job.state);
  const blocker = chaseBlocker(row, co);
  const interest = accruedInterest(row.outstandingCents, job, rule, today);
  const inBooks = d.releases.some((r) => r.source === "quickbooks");
  const typed = d.releases.some((r) => r.source !== "quickbooks");
  const current = d.messages.find((m) => UNRESOLVED.includes(m.status));
  const history = d.messages.filter((m) => m.status === "sent" || m.status === "skipped");
  const upcoming =
    timing.release && row.status === "owed"
      ? projectSchedule(
          plannedDates(job.completedOn!, timing),
          [...pastSteps(d.messages, co.timezone).filter((p) => p.resolvedOn), ...(current ? [{ step: current.step, resolvedOn: today }] : [])],
          job.promisedOn,
          today,
          timing.claim?.on,
        )
      : [];

  return (
    <div className="stack" style={{ "--gap": "var(--s5)" } as React.CSSProperties}>
      <p className="small"><Link href="/jobs">All jobs</Link></p>
      <header className="stack" style={{ "--gap": "var(--s3)" } as React.CSSProperties}>
        <h1>{job.name}</h1>
        <p>
          {gc.name}, {rule?.name ?? job.state}, {job.sector === "private" ? "private" : "public"} work
          {job.jobNumber && `, job ${job.jobNumber}`}
        </p>
        <HeldBar row={row} />
        <p>
          <span className="strong">{formatMoney(row.outstandingCents)} still held</span>
          {row.releasedCents > 0 && `, ${formatMoney(row.releasedCents)} received`}
          {job.completedOn && row.outstandingCents > 0 && `, ${daysBetween(job.completedOn, today)} days since you finished`}
        </p>
      </header>

      <div className={s.cols}>
        <div className="stack" style={{ "--gap": "var(--s6)" } as React.CSSProperties}>
          <section className="stack" id="request">
            <h2>Requests to {gc.name}</h2>
            {row.status === "closed" && <p className="note">You closed this job{job.closedReason ? `: ${job.closedReason}` : ""}.</p>}
            {row.status === "paid" && <p className="note good">Paid in full{row.lastReleaseOn ? ` on ${formatDate(row.lastReleaseOn)}` : ""}.</p>}
            {job.chaseState === "paused" && (
              <p className="note warn">Paused{job.pausedReason ? `: ${job.pausedReason}` : ". Nothing goes out until you resume."}</p>
            )}
            {job.promisedOn && job.chaseState === "on" && (
              <p className="note">They said they&apos;d pay by {formatDate(job.promisedOn)}. If they don&apos;t, the next request is ready two days later.</p>
            )}

            {current && ["draft", "failed", "unknown"].includes(current.status) && (
              <div className={s.slip}>
                <ActionForm action={act.approveAndSend.bind(null, id, current.id)} className="form" key={current.id}>
                  <p>
                    <StepTag step={current.step}>{CHASE_STEPS[current.step].name}</StepTag> to {current.toEmail}
                  </p>
                  {current.status === "failed" && <p className="note stop">This wasn&apos;t sent. {current.error}</p>}
                  {current.status === "unknown" && (
                    <p className="note stop">
                      We couldn&apos;t confirm whether this was sent. Ask the GC if it arrived. If it did, mark it as sent below. If
                      it didn&apos;t, send it again.
                    </p>
                  )}
                  <Field label="Subject"><input name="subject" required maxLength={200} defaultValue={current.subject} /></Field>
                  <Field label="Message" hint={d.files.length ? `Attached: ${d.files.map((f) => f.name).join(", ")}` : "Files you add on the right are attached automatically."}>
                    <textarea name="body" required maxLength={8000} defaultValue={current.body} />
                  </Field>
                  <div className="row"><Submit busy="Sending…">{current.status === "unknown" ? "Send again" : "Approve and send"}</Submit></div>
                </ActionForm>
                {current.status === "unknown" && (
                  <ActionForm action={async () => { "use server"; return act.markSent(id, current.id); }} className={s.skip}>
                    <Submit className="link">It arrived, mark as sent</Submit>
                  </ActionForm>
                )}
                {current.status === "draft" && (
                  <ActionForm action={async () => { "use server"; return act.skipStep(id, current.id); }} className={s.skip}>
                    <Submit className="link">Skip this one</Submit>
                  </ActionForm>
                )}
              </div>
            )}

            {job.chaseState !== "on" && row.status !== "paid" && row.status !== "closed" && (
              blocker ? (
                <p className="note">{blocker}</p>
              ) : (
                <ActionForm action={async () => { "use server"; return act.startChase(id); }} className="">
                  {job.chaseState === "off" && (
                    <p style={{ marginBottom: "var(--s3)" }}>Five emails, from a friendly closeout note to a final request. You see each one before it goes.</p>
                  )}
                  <Submit>{job.chaseState === "paused" ? "Resume the chase" : "Start the chase"}</Submit>
                </ActionForm>
              )
            )}

            {(history.length > 0 || upcoming.length > 0) && (
              <ol className={s.plan}>
                {history.map((m) => (
                  <li key={m.id}>
                    <span>{formatDate(m.sentAt ? todayIn(co.timezone, m.sentAt) : m.dueOn)}</span>
                    <span>
                      <StepTag step={m.step}>{CHASE_STEPS[m.step].name}</StepTag> {STATUS[m.status]}
                      {m.delivery === "bounced" && <span className="strong"> but it bounced</span>}
                      {m.status === "sent" && (
                        <details className={s.fold}>
                          <summary className="small">Read it</summary>
                          <p className="strong">{m.subject}</p>
                          <p style={{ whiteSpace: "pre-line" }}>{m.body}</p>
                        </details>
                      )}
                    </span>
                  </li>
                ))}
                {current && (
                  <li>
                    <span>{formatDate(current.dueOn)}</span>
                    <span><StepTag step={current.step}>{CHASE_STEPS[current.step].name}</StepTag> {STATUS[current.status]}</span>
                  </li>
                )}
                {upcoming.map((u) => (
                  <li key={u.step} className="muted">
                    <span>{formatDate(u.on)}</span>
                    <span><StepTag step={u.step}>{CHASE_STEPS[u.step].name}</StepTag> planned</span>
                  </li>
                ))}
              </ol>
            )}

            {job.chaseState === "on" && (
              <details className={s.fold}>
                <summary>They replied</summary>
                <div className="stack">
                  <ActionForm action={act.savePromise.bind(null, id)}>
                    <Field label="They said they'd pay by"><input name="promisedOn" type="date" required min={today} /></Field>
                    <div><Submit className="btn quiet">Save the date</Submit></div>
                  </ActionForm>
                  <ActionForm action={act.pauseChase.bind(null, id)}>
                    <Field label="Or pause the chase" hint="For example, a punch list item they're disputing.">
                      <input name="reason" maxLength={200} placeholder="Why (optional)" />
                    </Field>
                    <div><Submit className="btn quiet">Pause the chase</Submit></div>
                  </ActionForm>
                </div>
              </details>
            )}
          </section>

          <section className="stack">
            <h2>Money</h2>
            {row.outstandingCents > 0 && (
              <ActionForm action={act.recordPayment.bind(null, id)}>
                <div className="pair">
                  <Field label="Retainage received"><input name="amount" required inputMode="decimal" placeholder={formatMoney(row.outstandingCents)} /></Field>
                  <Field label="On"><input name="receivedOn" type="date" required defaultValue={today} max={today} /></Field>
                </div>
                <div><Submit>Record payment</Submit></div>
              </ActionForm>
            )}
            {inBooks && typed && (
              <p className="note">
                This job has payments typed here and payments from QuickBooks. We treat them as the same money and only add
                what QuickBooks has beyond the typed ones. If they&apos;re separate checks, enter them all in QuickBooks and
                remove the typed ones.
              </p>
            )}
            {d.releases.length > 0 && (
              <div className="table-scroll">
                <table>
                  <caption className="visually-hidden">Payments</caption>
                  <thead><tr><th>Received</th><th className="num">Amount</th><th /></tr></thead>
                  <tbody>
                    {d.releases.map((r) => (
                      <tr key={r.id}>
                        <td>{formatDate(r.receivedOn)}</td>
                        <td className="num">{formatMoney(r.amountCents)}</td>
                        <td className="num">
                          {r.source === "quickbooks" ? "QuickBooks" : (
                            <ActionForm className="" confirm="Remove this payment?" action={async () => { "use server"; return act.deletePayment(id, r.id); }}>
                              <Submit className="link">Remove</Submit>
                            </ActionForm>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="table-scroll">
              <table>
                <caption className="visually-hidden">Invoices with retainage</caption>
                <thead><tr><th>Invoice</th><th>Date</th><th className="num">Billed</th><th className="num">Held</th><th /></tr></thead>
                <tbody>
                  {d.items.map((i) => (
                    <tr key={i.id}>
                      <td>{i.invoiceNumber ?? "No number"}</td>
                      <td>{formatDate(i.invoicedOn)}</td>
                      <td className="num">{i.billedCents ? formatMoney(i.billedCents) : ""}</td>
                      <td className="num">{formatMoney(i.retainedCents)}</td>
                      <td className="num">
                        {i.source === "quickbooks" ? "QuickBooks" : (
                          <ActionForm className="" confirm="Remove this invoice?" action={async () => { "use server"; return act.deleteInvoice(id, i.id); }}>
                            <Submit className="link">Remove</Submit>
                          </ActionForm>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details className={s.fold}>
              <summary>Add an invoice</summary>
              <ActionForm action={act.addInvoice.bind(null, id)}>
                <div className="pair">
                  <Field label="Invoice number"><input name="invoiceNumber" maxLength={60} /></Field>
                  <Field label="Invoice date"><input name="invoicedOn" type="date" /></Field>
                  <Field label="Amount billed"><input name="billed" inputMode="decimal" /></Field>
                  <Field label="Retainage held"><input name="retained" required inputMode="decimal" /></Field>
                </div>
                <div><Submit className="btn quiet">Add invoice</Submit></div>
              </ActionForm>
            </details>
          </section>

          {d.log.length > 0 && (
            <details className={s.fold}>
              <summary>History</summary>
              <ul className={s.list}>
                {d.log.map((l) => <li key={l.id}>{formatDate(todayIn(co.timezone, l.createdAt))}: {l.text}</li>)}
              </ul>
            </details>
          )}
        </div>

        <aside className="stack" style={{ "--gap": "var(--s6)" } as React.CSSProperties}>
          <section className="stack">
            <h2>Dates that matter</h2>
            {timing.release ? (
              <dl className={s.facts}>
                {timing.notice && (
                  <div>
                    <dt>Notice to the owner due</dt>
                    <dd>
                      <span className={s.big}>{formatDate(timing.notice.on)}</span>{timing.notice.on < today ? " (passed)" : `, in ${daysBetween(today, timing.notice.on)} days`}
                      <br /><span className="small">{timing.notice.explain} Miss it and you can lose the lien.</span>
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{timing.claim?.kind === "bond" || job.sector === "public" ? "Payment bond claim deadline" : "Lien deadline"}</dt>
                  {timing.claim ? (
                    <dd>
                      <span className={s.big}>{formatDate(timing.claim.on)}</span>{timing.claim.on < today ? " (passed)" : `, in ${daysBetween(today, timing.claim.on)} days`}
                      <br /><span className="small">{timing.claim.explain}{timing.claim.early && " The real deadline may be later."}</span>
                    </dd>
                  ) : (
                    <dd className="small">We don&apos;t have a date for this in {rule?.name}. {timing.claimNote}</dd>
                  )}
                </div>
                {rule && rule.sources.length > 0 && (
                  <div>
                    <dt>Notices to have sent early</dt>
                    <dd className="small">{rule.preliminaryNotice}</dd>
                  </div>
                )}
                <div>
                  <dt>Retainage due</dt>
                  <dd><span className={s.big}>{formatDate(timing.release.on)}</span><br /><span className="small">{timing.release.explain}</span></dd>
                </div>
                {interest && (
                  <div>
                    <dt>Late interest, estimated</dt>
                    <dd>{formatMoney(interest.cents)} at {interest.annualPercent}% a year since {formatDate(interest.since)}</dd>
                  </div>
                )}
              </dl>
            ) : (
              <p>Enter the last day you worked on this job to see its deadlines.</p>
            )}
            {rule && timing.release && (
              <p className="note warn small">
                {rule.confidence === "low" && "We haven't confirmed this state's rules. "}
                This is our reading of the rules, not legal advice. Confirm every deadline with a construction attorney.{" "}
                {rule.sources.length > 0 && <Link href={`/guides/${stateSlug(rule)}`}>See the {rule.name} rules and sources</Link>}
              </p>
            )}
            <details className={s.fold} open={!job.completedOn}>
              <summary>Edit dates</summary>
              <ActionForm action={act.saveDates.bind(null, id)}>
                <Field label="Last day you worked on it"><input name="completedOn" type="date" max={today} defaultValue={job.completedOn ?? ""} /></Field>
                <Field label="Release date in your subcontract"><input name="contractReleaseOn" type="date" defaultValue={job.contractReleaseOn ?? ""} /></Field>
                <Field label="GC was paid the retainage" hint={timing.missing === "gcPaidOn" ? `${rule?.name} counts from this date. Ask the GC or the owner.` : undefined}>
                  <input name="gcPaidOn" type="date" defaultValue={job.gcPaidOn ?? ""} />
                </Field>
                <Field label="Project substantially complete" hint={timing.missing === "substantialCompletionOn" ? `${rule?.name} counts from this date.` : undefined}>
                  <input name="substantialCompletionOn" type="date" defaultValue={job.substantialCompletionOn ?? ""} />
                </Field>
                <Field label="Project finally complete" hint={timing.missing === "finalCompletionOn" ? `${rule?.name} counts from this date.` : undefined}>
                  <input name="finalCompletionOn" type="date" defaultValue={job.finalCompletionOn ?? ""} />
                </Field>
                <div><Submit className="btn quiet">Save dates</Submit></div>
              </ActionForm>
            </details>
          </section>

          <section className="stack">
            <h2>Closeout checklist</h2>
            <p className="small">Finished items are mentioned in your requests.</p>
            <ul className={s.list}>
              {d.closeout.map((c) => (
                <li key={c.id}>
                  <ActionForm className="" action={async () => { "use server"; return act.toggleCloseout(id, c.id, !c.doneAt); }}>
                    <Submit className={`link ${s.tick}`} busy={c.label}><span aria-hidden="true">{c.doneAt ? "☑" : "☐"}</span> {c.label}<span className="visually-hidden">{c.doneAt ? ", done" : ", to do"}</span></Submit>
                  </ActionForm>
                </li>
              ))}
            </ul>
            <details className={s.fold}>
              <summary>Add an item</summary>
              <ActionForm action={act.addCloseout.bind(null, id)}>
                <Field label="Document or task"><input name="label" required maxLength={120} /></Field>
                <div><Submit className="btn quiet">Add item</Submit></div>
              </ActionForm>
            </details>
          </section>

          <section className="stack">
            <h2>Files to attach</h2>
            <ul className={s.list}>
              {d.files.map((f) => (
                <li key={f.id}>
                  <a href={`/jobs/${id}/files/${f.id}`}>{f.name}</a>{" "}
                  <ActionForm className="" confirm={`Remove ${f.name}?`} action={async () => { "use server"; return act.deleteFile(id, f.id); }}>
                    <Submit className="link small">Remove</Submit>
                  </ActionForm>
                </li>
              ))}
            </ul>
            <ActionForm action={act.uploadFile.bind(null, id)}>
              <Field label="Add a PDF" hint="Up to 3 MB each, 5 per job. Every file goes out with each request.">
                <input name="file" type="file" accept="application/pdf" required />
              </Field>
              <div><Submit className="btn quiet" busy="Uploading…">Add file</Submit></div>
            </ActionForm>
          </section>

          <details className={s.fold}>
            <summary>Edit job details</summary>
            <ActionForm action={act.saveDetails.bind(null, id)}>
              <Field label="Job name"><input name="name" required maxLength={160} defaultValue={job.name} /></Field>
              <Field label="Job number"><input name="jobNumber" maxLength={60} defaultValue={job.jobNumber ?? ""} /></Field>
              <Field label="State">
                <select name="state" defaultValue={job.state}>{US_STATES.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select>
              </Field>
              <Field label="Who owns the project?">
                <select name="sector" defaultValue={job.sector}>
                  <option value="private">A private owner</option>
                  <option value="public">A city, county, state or school</option>
                </select>
              </Field>
              <Field label="Contact for this job" hint={`Leave both blank to use ${gc.name}'s contact${gc.contactEmail ? `, ${gc.contactEmail}` : ""}.`}>
                <input name="contactName" maxLength={120} defaultValue={job.contactName ?? ""} placeholder={to.name ?? "Name"} />
              </Field>
              <Field label="Their email"><input name="contactEmail" type="email" defaultValue={job.contactEmail ?? ""} placeholder={to.email ?? ""} /></Field>
              <div><Submit className="btn quiet">Save details</Submit></div>
            </ActionForm>
          </details>

          <details className={s.fold}>
            <summary>Close or delete this job</summary>
            <div className="stack">
              {job.closedAt ? (
                <ActionForm className="" action={async () => { "use server"; return act.reopenJob(id); }}><Submit className="btn quiet">Reopen job</Submit></ActionForm>
              ) : (
                <ActionForm action={act.closeJob.bind(null, id)}>
                  <Field label="Stop chasing and close" hint="For example, you settled for less or wrote it off.">
                    <input name="reason" maxLength={200} placeholder="Why (optional)" />
                  </Field>
                  <div><Submit className="btn quiet">Close job</Submit></div>
                </ActionForm>
              )}
              <ActionForm className="" confirm="Delete this job and everything in it? This can't be undone." action={async () => { "use server"; return act.deleteJob(id); }}>
                <Submit className="btn danger">Delete job</Submit>
              </ActionForm>
            </div>
          </details>
        </aside>
      </div>
    </div>
  );
}
