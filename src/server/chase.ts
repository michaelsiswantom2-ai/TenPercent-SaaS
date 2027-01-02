import "server-only";
import { and, asc, count, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getStateRule } from "@/data/states";
import type { Db } from "@/db";
import { alertSent, blockedEmail, chaseMessage, company, project, projectFile, type ChaseMessage, type Company, type MessageStatus } from "@/db/schema";
import { CHASE_STEPS, nextStep, plannedDates, writeLetter, type PastStep } from "@/domain/chase";
import { accessFor } from "@/domain/plans";
import { claimDates, dueAlert } from "@/domain/timing";
import { formatDate, todayIn } from "@/lib/dates";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/money";
import { sendEmail, type Mailer } from "./email";
import { clearOldSlots, emailHash, takeSlot } from "./limits";
import { getJob, getJobDetail, listJobs, logActivity, type JobRow } from "./jobs";

const MAX_ATTEMPTS = 5;
/** A claim older than this was abandoned by a crashed sender. Runs stop after 5 minutes. */
const CLAIM_LOST_MS = 10 * 60_000;
/** Statuses that hold a step open until the sub or a sender settles it. */
export const UNRESOLVED: MessageStatus[] = ["draft", "approved", "sending", "failed", "unknown"];

export function pastSteps(messages: ChaseMessage[], timezone: string): PastStep[] {
  return messages
    .filter((m) => m.status !== "cancelled")
    .map((m) => ({
      step: m.step,
      skipped: m.status === "skipped",
      resolvedOn:
        m.status === "sent" ? todayIn(timezone, m.sentAt!) : m.status === "skipped" ? m.dueOn : null,
    }));
}

/** Why a job can't be chased right now, in words for the user. null = it can. */
export function chaseBlocker(row: JobRow, co: Company, now = new Date()): string | null {
  if (row.status === "closed") return "This job is closed.";
  if (row.status === "paid") return "The retainage has been paid.";
  if (!row.job.completedOn) return "Enter the day your work finished to start the chase.";
  if (row.outstandingCents <= 0) return "Add the retainage held on this job first.";
  if (!row.to.email) return "Add an email address for the GC.";
  if (!accessFor(co, now).canSend) return "Your trial has ended. Choose a plan to keep sending.";
  return null;
}

/** The facts a message quotes or depends on. */
const basisOf = (row: JobRow) => JSON.stringify([row.outstandingCents, row.to.email, row.job.promisedOn]);

/** A sender that crashed mid-send may or may not have sent. Never guess: flag it for the sub. */
function flagLostClaims(db: Db, companyId: string, now: Date) {
  return db
    .update(chaseMessage)
    .set({ status: "unknown", error: "The sender stopped before it heard back." })
    .where(
      and(
        eq(chaseMessage.companyId, companyId),
        eq(chaseMessage.status, "sending"),
        lt(chaseMessage.claimedAt, new Date(now.getTime() - CLAIM_LOST_MS)),
      ),
    );
}

/**
 * Makes the job's unsent message match reality: withdraws it if the chase is
 * off, paid, paused or the job changed, then drafts the next step if it's due.
 * Safe to call any time and after every edit; running it twice changes nothing.
 */
export async function reconcileJob(
  db: Db,
  co: Company,
  projectId: string,
  opts: { now?: Date; redraft?: boolean } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    // One at a time per job, so a draft can't be written from numbers that just changed.
    await tx
      .select({ id: project.id })
      .from(project)
      .where(and(eq(project.id, projectId), eq(project.companyId, co.id)))
      .for("no key update");
    const row = await getJob(tx, co.id, projectId);
    if (!row) return;
    const live = row.job.chaseState === "on" && !chaseBlocker(row, co, now);
    const basis = basisOf(row);

    const unsent = and(
      eq(chaseMessage.companyId, co.id),
      eq(chaseMessage.projectId, projectId),
      inArray(chaseMessage.status, ["draft", "approved", "failed"]),
    );
    await tx
      .update(chaseMessage)
      .set({ status: "cancelled" })
      .where(!live || opts.redraft ? unsent : and(unsent, ne(chaseMessage.basis, basis)));
    if (!live) return;

    const today = todayIn(co.timezone, now);
    const detail = await getJobDetail(tx, co.id, projectId);
    // Anything still unresolved is the current step; wait for it.
    if (detail.messages.some((m) => UNRESOLVED.includes(m.status))) return;

    const next = nextStep(
      plannedDates(row.job.completedOn!, row.timing),
      pastSteps(detail.messages, co.timezone),
      row.job.promisedOn,
      row.timing.claim?.on,
    );
    if (!next || next.on > today) return;

    const letter = writeLetter(next.step, {
      companyName: co.name,
      senderName: co.senderName,
      phone: co.phone,
      gcContactName: row.to.name,
      projectName: row.job.name,
      jobNumber: row.job.jobNumber,
      outstandingCents: row.outstandingCents,
      sector: row.job.sector,
      completedOn: row.job.completedOn!,
      timing: row.timing,
      rule: getStateRule(row.job.state),
      today,
      closeoutDone: detail.closeout.filter((c) => c.doneAt).map((c) => c.label),
      attachments: detail.files.map((f) => f.name),
    });
    const auto = co.autoSend && !CHASE_STEPS[next.step].firm;
    await tx
      .insert(chaseMessage)
      .values({
        companyId: co.id,
        projectId,
        step: next.step,
        status: auto ? "approved" : "draft",
        autoApproved: auto,
        basis,
        dueOn: today,
        toEmail: row.to.email!,
        ...letter,
      })
      .onConflictDoNothing();
  });
}

/** Emails a company may send to GCs in a day. Low in the trial, so a throwaway account can't be used to spam. */
const DAILY_SENDS = { trial: 10, paid: 150 };
/** All trial accounts together, because each new sign-up would otherwise bring its own allowance. */
const ALL_TRIALS_DAILY = 300;
/** Under a full day, so messages held back last night do go out in the next daily run. */
const LIMIT_HOURS = 18;
/** Why a chase was switched off by us. Cleared once the sub has been told. */
const OVER_PLAN = "Over the number of jobs the plan covers";

export type SendOutcome = { ok: true } | { ok: false; error: string };

/**
 * Sends one approved message. Two senders can race here (the daily run and a
 * click), so the row is claimed first and only the claimer sends.
 */
export async function sendMessage(
  db: Db,
  co: Company,
  messageId: string,
  mail: Mailer = sendEmail,
  now = new Date(),
): Promise<SendOutcome> {
  const [msg] = await db
    .update(chaseMessage)
    .set({ status: "sending", claimedAt: now })
    .where(and(eq(chaseMessage.id, messageId), eq(chaseMessage.companyId, co.id), eq(chaseMessage.status, "approved")))
    .returning();
  if (!msg) return { ok: false, error: "This message was already handled." };

  const settle = (set: Partial<typeof chaseMessage.$inferInsert>) =>
    db.update(chaseMessage).set(set).where(eq(chaseMessage.id, msg.id));

  if (msg.autoApproved) {
    const [fresh] = await db.select({ autoSend: company.autoSend }).from(company).where(eq(company.id, co.id));
    if (!fresh?.autoSend) {
      await settle({ status: "draft", autoApproved: false });
      return { ok: false, error: "Automatic sending is off, so this is waiting for your approval." };
    }
  }

  // Last look: money may have arrived since this was approved.
  const row = await getJob(db, co.id, msg.projectId);
  const blocker = !row ? "This job no longer exists." : row.job.chaseState !== "on" ? "The chase is paused." : chaseBlocker(row, co, now);
  if (!row || blocker) {
    await settle({ status: "cancelled" });
    return { ok: false, error: blocker! };
  }
  if (msg.basis !== null && msg.basis !== basisOf(row)) {
    await settle({ status: "cancelled" });
    await reconcileJob(db, co, msg.projectId, { now });
    return { ok: false, error: "This job changed after the request was written, so we didn't send it. Reload the page to see the new one." };
  }

  const [blocked] = await db.select().from(blockedEmail).where(eq(blockedEmail.email, msg.toEmail.toLowerCase()));
  if (blocked) {
    const error = "This address asked not to get email from TenPercent. Write to them directly, or use another contact.";
    await settle({ status: "failed", error });
    return { ok: false, error };
  }

  const trial = accessFor(co, now).state === "trial";
  // By sign-in address, which survives deleting the account and can't be edited.
  const own = { bucket: `sender:${emailHash(co.replyToEmail)}`, max: trial ? DAILY_SENDS.trial : DAILY_SENDS.paid, hours: LIMIT_HOURS };
  const full = await takeSlot(db, trial ? [own, { bucket: "trials", max: ALL_TRIALS_DAILY, hours: LIMIT_HOURS }] : [own], now);
  if (full) {
    await settle({ status: "approved" });
    if (full !== own) console.error(`All trial accounts together reached ${full.max} emails in a day`);
    return {
      ok: false,
      error:
        full === own
          ? `You've sent ${own.max} requests in the last day, the most allowed. This one is approved and will go out with the next daily run.`
          : "We're sending more email than usual today. This one is approved and will go out with the next daily run.",
    };
  }

  const files = await db
    .select({ name: projectFile.name, content: projectFile.content })
    .from(projectFile)
    .where(and(eq(projectFile.projectId, msg.projectId), eq(projectFile.companyId, co.id)));

  const footer = [co.name, co.address].filter(Boolean).join(", ");
  const result = await mail({
    to: msg.toEmail,
    fromName: `${co.senderName}, ${co.name}`,
    replyTo: co.replyToEmail,
    subject: msg.subject,
    text: `${msg.body}\n\n--\nSent for ${footer} with TenPercent. Replies go straight to ${co.replyToEmail}.`,
    attachments: files,
    idempotencyKey: `chase-${msg.id}`,
  });

  const attempts = msg.attempts + 1;
  const name = CHASE_STEPS[msg.step].name;
  if (result.ok) {
    await settle({ status: "sent", sentAt: now, providerId: result.id, attempts, error: null });
    await logActivity(db, co.id, msg.projectId, `${name} sent to ${msg.toEmail}`);
    // A separate email rather than a cc, so a bounce report is always about the GC's address.
    const copy = await mail({
      to: co.replyToEmail,
      fromName: "TenPercent",
      subject: `Sent: ${msg.subject}`,
      text: `We sent this to ${msg.toEmail}. Their reply will come to you.\n\n${msg.body}`,
      idempotencyKey: `copy-${msg.id}`,
    });
    if (!copy.ok) console.error(`Copy of message ${msg.id} not sent: ${copy.error}`);
    return { ok: true };
  }
  if (result.unknown) {
    await settle({ status: "unknown", attempts, error: result.error });
    await logActivity(db, co.id, msg.projectId, `${name} may not have been sent: ${result.error}`);
    return { ok: false, error: "We couldn't confirm whether this was sent. Ask the GC if it arrived before you send it again." };
  }
  const retry = result.retry && attempts < MAX_ATTEMPTS;
  await settle({ status: retry ? "approved" : "failed", attempts, error: result.error });
  if (!retry) await logActivity(db, co.id, msg.projectId, `${name} could not be sent: ${result.error}`);
  return { ok: false, error: retry ? `${result.error}. We'll try again on the next daily run.` : result.error };
}

/** The sub says an unconfirmed message did arrive, so the chase moves on from it. */
export async function confirmSent(db: Db, companyId: string, messageId: string) {
  const [m] = await db
    .update(chaseMessage)
    .set({ status: "sent", sentAt: sql`coalesce(${chaseMessage.claimedAt}, now())`, error: null })
    .where(and(eq(chaseMessage.id, messageId), eq(chaseMessage.companyId, companyId), eq(chaseMessage.status, "unknown")))
    .returning();
  if (m) await logActivity(db, companyId, m.projectId, `${CHASE_STEPS[m.step].name} marked as sent`);
}

/**
 * Approves a waiting message with the user's edits. A failed or unconfirmed one is replaced by
 * a fresh copy, because the email provider ties its id to the original text.
 */
export async function approveMessage(
  db: Db,
  companyId: string,
  messageId: string,
  edit: { subject: string; body: string },
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const mine = and(eq(chaseMessage.id, messageId), eq(chaseMessage.companyId, companyId));
    const [ok] = await tx
      .update(chaseMessage)
      .set({ ...edit, status: "approved", autoApproved: false })
      .where(and(mine, eq(chaseMessage.status, "draft")))
      .returning({ id: chaseMessage.id });
    if (ok) return ok.id;
    const [old] = await tx
      .update(chaseMessage)
      .set({ status: "cancelled" })
      .where(and(mine, inArray(chaseMessage.status, ["failed", "unknown"])))
      .returning();
    if (!old) return null;
    const { companyId: c, projectId, step, dueOn, toEmail, basis } = old;
    const [copy] = await tx
      .insert(chaseMessage)
      .values({ companyId: c, projectId, step, dueOn, toEmail, basis, ...edit, status: "approved" })
      .returning({ id: chaseMessage.id });
    return copy.id;
  });
}

/** Jobs being chased right now, for the plan limit. */
export async function countChasing(db: Db, companyId: string, exceptProjectId?: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(project)
    .where(
      and(
        eq(project.companyId, companyId),
        inArray(project.chaseState, ["on", "paused"]),
        isNull(project.closedAt),
        exceptProjectId ? ne(project.id, exceptProjectId) : undefined,
      ),
    );
  return r.n;
}

/** Stops the newest chases beyond what the plan covers, e.g. after a downgrade. */
async function enforcePlan(db: Db, co: Company, now: Date): Promise<void> {
  const access = accessFor(co, now);
  if (!access.canSend || access.activeJobs === null) return;
  const chasing = await db
    .select({ id: project.id, name: project.name })
    .from(project)
    .where(and(eq(project.companyId, co.id), inArray(project.chaseState, ["on", "paused"]), isNull(project.closedAt)))
    .orderBy(asc(project.createdAt), asc(project.id));
  const over = chasing.slice(access.activeJobs);
  if (!over.length) return;
  await db.update(project).set({ chaseState: "off", pausedReason: OVER_PLAN }).where(inArray(project.id, over.map((p) => p.id)));
  for (const p of over) await logActivity(db, co.id, p.id, "Chase stopped: over the number of jobs the plan covers");
}

/** The daily run for one company: draft what's due, send what's approved, warn about deadlines. */
export async function runCompanyDay(db: Db, co: Company, mail: Mailer = sendEmail, now = new Date(), stopAt = Infinity) {
  const today = todayIn(co.timezone, now);
  await flagLostClaims(db, co.id, now);

  const before = await listJobs(db, co.id);
  // Paid jobs leave the chase, which frees their slot on the plan.
  const paid = before.filter((r) => r.status === "paid" && r.job.chaseState !== "off").map((r) => r.job.id);
  if (paid.length) await db.update(project).set({ chaseState: "off" }).where(inArray(project.id, paid));
  await enforcePlan(db, co, now);
  for (const r of before) if (r.job.chaseState !== "off") await reconcileJob(db, co, r.job.id, { now });

  const sendable = await db
    .select({ id: chaseMessage.id })
    .from(chaseMessage)
    .where(and(eq(chaseMessage.companyId, co.id), eq(chaseMessage.status, "approved")));
  let sent = 0;
  // False leaves the company for the next hourly run.
  let done = true;
  for (const m of sendable) {
    if (Date.now() > stopAt) {
      done = false;
      break;
    }
    if ((await sendMessage(db, co, m.id, mail, now)).ok) sent++;
  }

  // One email to the sub: new drafts to approve, and claim deadlines coming up.
  const rows = (await listJobs(db, co.id)).filter((r) => r.status === "owed" && r.outstandingCents > 0);
  const lines: string[] = [];
  const keys: { projectId: string; key: string }[] = [];
  const stopped = await db
    .select({ id: project.id, name: project.name })
    .from(project)
    .where(and(eq(project.companyId, co.id), eq(project.chaseState, "off"), eq(project.pausedReason, OVER_PLAN)))
    .orderBy(asc(project.createdAt), asc(project.id));
  if (stopped.length) {
    lines.push(`CHASE STOPPED: your plan covers fewer jobs than you were chasing, so we stopped ${stopped.map((p) => p.name).join(", ")}. Move up a plan to start them again.`);
  }
  const already = new Set(
    (await db.select().from(alertSent).where(eq(alertSent.companyId, co.id))).map((a) => `${a.projectId}|${a.key}`),
  );
  for (const r of rows) {
    for (const d of claimDates(r.timing)) {
      const a = dueAlert(d, today);
      if (!a || already.has(`${r.job.id}|${a.key}`)) continue;
      const what = { notice: "deadline to give the owner notice before a lien", lien: "lien filing deadline", bond: "payment bond claim deadline" }[d.kind];
      lines.push(
        `DEADLINE: ${r.job.name} (${r.job.state}), ${formatMoney(r.outstandingCents)} held. By our reading the ${what} is ${formatDate(d.on)}, ${a.daysLeft} day${a.daysLeft === 1 ? "" : "s"} away.${d.kind === "notice" ? " Missing it can lose you the lien." : ""} Confirm it with a construction attorney now.`,
      );
      keys.push({ projectId: r.job.id, key: a.key });
    }
  }
  const waiting = await db
    .select({ id: chaseMessage.id, projectId: chaseMessage.projectId, step: chaseMessage.step, status: chaseMessage.status })
    .from(chaseMessage)
    .where(and(eq(chaseMessage.companyId, co.id), inArray(chaseMessage.status, ["draft", "failed", "unknown"])));
  for (const d of waiting) {
    const key = `${d.status}:${d.id}`;
    if (already.has(`${d.projectId}|${key}`)) continue;
    const r = rows.find((x) => x.job.id === d.projectId);
    if (!r) continue;
    const what = `${CHASE_STEPS[d.step].name} for ${r.job.name}, ${formatMoney(r.outstandingCents)} held by ${r.gc.name}.`;
    lines.push(
      d.status === "draft"
        ? `READY TO SEND: ${what}`
        : d.status === "failed"
          ? `NOT SENT: ${what} Open the job to see why and send it again.`
          : `CHECK THIS ONE: ${what} We couldn't confirm whether it was sent. The chase waits until you tell us.`,
    );
    keys.push({ projectId: d.projectId, key });
  }
  if (lines.length) {
    const res = await mail({
      to: co.replyToEmail,
      fromName: "TenPercent",
      subject: lines.some((l) => l.startsWith("DEADLINE"))
        ? "A claim deadline is coming up"
        : lines.every((l) => l.startsWith("READY"))
          ? "Retainage requests ready to send"
          : "A retainage chase needs you",
      text: `${lines.join("\n\n")}\n\nReview and send: ${env().APP_URL}/jobs\n\nDates come from our state rules table and the dates you entered. They are not legal advice.`,
      // By the hour, because a later run on the same day may have more to say.
      idempotencyKey: `digest-${co.id}-${now.toISOString().slice(0, 13)}`,
    });
    // Only remember what went out, so a failed email is tried again in the next run.
    if (!res.ok) done = false;
    if (res.ok && stopped.length) await db.update(project).set({ pausedReason: null }).where(inArray(project.id, stopped.map((p) => p.id)));
    if (res.ok && keys.length) await db.insert(alertSent).values(keys.map((k) => ({ ...k, companyId: co.id }))).onConflictDoNothing();
  }
  return { sent, alerts: lines.length, done };
}

/** Later runs on the same day only pick up companies an earlier run didn't finish. */
const RUN_GAP_MS = 12 * 3_600_000;

/** Entry point for the schedule. One company failing doesn't stop the rest. */
export async function runDaily(db: Db, mail: Mailer = sendEmail, now = new Date(), stopAt = Infinity) {
  await clearOldSlots(db, now);
  const due = await db
    .select({ id: company.id })
    .from(company)
    .where(or(isNull(company.lastRunAt), lt(company.lastRunAt, new Date(now.getTime() - RUN_GAP_MS))))
    .orderBy(sql`${company.lastRunAt} asc nulls first`);
  const result = { companies: 0, sent: 0, alerts: 0, failed: 0, left: 0 };
  for (const [i, { id }] of due.entries()) {
    if (Date.now() > stopAt) {
      result.left = due.length - i;
      console.error(`Daily run ran out of time with ${result.left} companies left`);
      break;
    }
    try {
      // Read now, not in the list above: settings may have changed while the run was busy.
      const [co] = await db.select().from(company).where(eq(company.id, id));
      if (!co) continue;
      const r = await runCompanyDay(db, co, mail, now, stopAt);
      if (r.done) await db.update(company).set({ lastRunAt: now }).where(eq(company.id, id));
      result.companies++;
      result.sent += r.sent;
      result.alerts += r.alerts;
    } catch (e) {
      result.failed++;
      console.error(`Daily run failed for company ${id}`, e);
    }
  }
  return result;
}
