import "server-only";
import { and, count, eq, gt, inArray, isNull, lt, ne, or } from "drizzle-orm";
import { getStateRule } from "@/data/states";
import type { Db } from "@/db";
import { alertSent, blockedEmail, chaseMessage, company, project, projectFile, type ChaseMessage, type Company } from "@/db/schema";
import { CHASE_STEPS, nextStep, plannedDates, writeLetter, type PastStep } from "@/domain/chase";
import { accessFor } from "@/domain/plans";
import { dueAlert } from "@/domain/timing";
import { formatDate, todayIn } from "@/lib/dates";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/money";
import { sendEmail, type Mailer } from "./email";
import { getJob, getJobDetail, listJobs, logActivity, type JobRow } from "./jobs";

const MAX_ATTEMPTS = 5;
/** A claim older than this was abandoned by a crashed sender. */
const CLAIM_STALE_MS = 10 * 60_000;
/** The provider only de-duplicates for 24 hours, so never auto-retry past this. */
const CLAIM_LOST_MS = 23 * 3_600_000;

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
  const row = await getJob(db, co.id, projectId);
  if (!row) return;
  const live = row.job.chaseState === "on" && !chaseBlocker(row, co, now);

  if (!live || opts.redraft) {
    await db
      .update(chaseMessage)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(chaseMessage.companyId, co.id),
          eq(chaseMessage.projectId, projectId),
          inArray(chaseMessage.status, ["draft", "approved", "failed"]),
        ),
      );
  }
  if (!live) return;

  const today = todayIn(co.timezone, now);
  const detail = await getJobDetail(db, co.id, projectId);
  // Anything still unresolved (draft, approved, sending, failed) is the current step; wait for it.
  if (detail.messages.some((m) => ["draft", "approved", "sending", "failed"].includes(m.status))) return;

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
  await db
    .insert(chaseMessage)
    .values({
      companyId: co.id,
      projectId,
      step: next.step,
      status: auto ? "approved" : "draft",
      dueOn: today,
      toEmail: row.to.email!,
      ...letter,
    })
    .onConflictDoNothing();
}

/** Emails a company may send to GCs in 24 hours. Low in the trial, so a throwaway account can't be used to spam. */
const DAILY_SENDS = { trial: 10, paid: 150 };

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
  const [recent] = await db
    .select({ n: count() })
    .from(chaseMessage)
    .where(and(eq(chaseMessage.companyId, co.id), gt(chaseMessage.sentAt, new Date(now.getTime() - 86_400_000))));
  const limit = accessFor(co, now).state === "trial" ? DAILY_SENDS.trial : DAILY_SENDS.paid;
  if (recent.n >= limit) {
    return { ok: false, error: `You've sent ${limit} requests in the last 24 hours, the most allowed. This one is approved and will go out with tomorrow's run.` };
  }

  const [msg] = await db
    .update(chaseMessage)
    .set({ status: "sending", claimedAt: now })
    .where(
      and(
        eq(chaseMessage.id, messageId),
        eq(chaseMessage.companyId, co.id),
        or(
          eq(chaseMessage.status, "approved"),
          and(eq(chaseMessage.status, "sending"), lt(chaseMessage.claimedAt, new Date(now.getTime() - CLAIM_STALE_MS))),
        ),
      ),
    )
    .returning();
  if (!msg) return { ok: false, error: "This message was already handled." };

  const settle = (set: Partial<typeof chaseMessage.$inferInsert>) =>
    db.update(chaseMessage).set(set).where(eq(chaseMessage.id, msg.id));

  // Last look: money may have arrived since this was approved.
  const row = await getJob(db, co.id, msg.projectId);
  const blocker = !row ? "This job no longer exists." : row.job.chaseState !== "on" ? "The chase is paused." : chaseBlocker(row, co, now);
  if (!row || blocker) {
    await settle({ status: "cancelled" });
    return { ok: false, error: blocker! };
  }

  const [blocked] = await db.select().from(blockedEmail).where(eq(blockedEmail.email, msg.toEmail.toLowerCase()));
  if (blocked) {
    const error = "This address asked not to get email from TenPercent. Write to them directly, or use another contact.";
    await settle({ status: "failed", error });
    return { ok: false, error };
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

  if (result.ok) {
    await settle({ status: "sent", sentAt: now, providerId: result.id, attempts: msg.attempts + 1, error: null });
    await logActivity(db, co.id, msg.projectId, `${CHASE_STEPS[msg.step].name} sent to ${msg.toEmail}`);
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
  const attempts = msg.attempts + 1;
  const retry = result.retry && attempts < MAX_ATTEMPTS;
  await settle({ status: retry ? "approved" : "failed", attempts, error: result.error });
  if (!retry) await logActivity(db, co.id, msg.projectId, `${CHASE_STEPS[msg.step].name} could not be sent: ${result.error}`);
  return { ok: false, error: retry ? `${result.error}. We'll try again on the next daily run.` : result.error };
}

/**
 * Approves a waiting message with the user's edits. A failed one is replaced by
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
      .set({ ...edit, status: "approved" })
      .where(and(mine, eq(chaseMessage.status, "draft")))
      .returning({ id: chaseMessage.id });
    if (ok) return ok.id;
    const [old] = await tx
      .update(chaseMessage)
      .set({ status: "cancelled" })
      .where(and(mine, eq(chaseMessage.status, "failed")))
      .returning();
    if (!old) return null;
    const { companyId: c, projectId, step, dueOn, toEmail } = old;
    const [copy] = await tx
      .insert(chaseMessage)
      .values({ companyId: c, projectId, step, dueOn, toEmail, ...edit, status: "approved" })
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

/** The daily run for one company: draft what's due, send what's approved, warn about deadlines. */
export async function runCompanyDay(db: Db, co: Company, mail: Mailer = sendEmail, now = new Date()) {
  const today = todayIn(co.timezone, now);

  // A claim this old may or may not have gone out. Don't risk sending it twice.
  await db
    .update(chaseMessage)
    .set({ status: "failed", error: "We couldn't confirm whether this was sent. Check your inbox for the copy before resending." })
    .where(
      and(
        eq(chaseMessage.companyId, co.id),
        eq(chaseMessage.status, "sending"),
        lt(chaseMessage.claimedAt, new Date(now.getTime() - CLAIM_LOST_MS)),
      ),
    );

  const before = await listJobs(db, co.id);
  // Paid jobs leave the chase, which frees their slot on the plan.
  const paid = before.filter((r) => r.status === "paid" && r.job.chaseState !== "off").map((r) => r.job.id);
  if (paid.length) await db.update(project).set({ chaseState: "off" }).where(inArray(project.id, paid));
  for (const r of before) if (r.job.chaseState !== "off") await reconcileJob(db, co, r.job.id, { now });

  const sendable = await db
    .select({ id: chaseMessage.id })
    .from(chaseMessage)
    .where(and(eq(chaseMessage.companyId, co.id), inArray(chaseMessage.status, ["approved", "sending"])));
  let sent = 0;
  for (const m of sendable) if ((await sendMessage(db, co, m.id, mail, now)).ok) sent++;

  // One email to the sub: new drafts to approve, and claim deadlines coming up.
  const rows = (await listJobs(db, co.id)).filter((r) => r.status === "owed" && r.outstandingCents > 0);
  const lines: string[] = [];
  const keys: { projectId: string; key: string }[] = [];
  const already = new Set(
    (await db.select().from(alertSent).where(eq(alertSent.companyId, co.id))).map((a) => `${a.projectId}|${a.key}`),
  );
  for (const r of rows) {
    const a = dueAlert(r.timing.claim, today);
    if (!a || already.has(`${r.job.id}|${a.key}`)) continue;
    const what = r.timing.claim!.kind === "lien" ? "lien filing" : "payment bond claim";
    lines.push(
      `DEADLINE: ${r.job.name} (${r.job.state}), ${formatMoney(r.outstandingCents)} held. By our reading the ${what} deadline is ${formatDate(r.timing.claim!.on)}, ${a.daysLeft} day${a.daysLeft === 1 ? "" : "s"} away. Confirm it with a construction attorney now.`,
    );
    keys.push({ projectId: r.job.id, key: a.key });
  }
  const drafts = await db
    .select({ id: chaseMessage.id, projectId: chaseMessage.projectId, step: chaseMessage.step })
    .from(chaseMessage)
    .where(and(eq(chaseMessage.companyId, co.id), eq(chaseMessage.status, "draft")));
  for (const d of drafts) {
    const key = `draft:${d.id}`;
    if (already.has(`${d.projectId}|${key}`)) continue;
    const r = rows.find((x) => x.job.id === d.projectId);
    if (!r) continue;
    lines.push(`READY TO SEND: ${CHASE_STEPS[d.step].name} for ${r.job.name}, ${formatMoney(r.outstandingCents)} held by ${r.gc.name}.`);
    keys.push({ projectId: d.projectId, key });
  }
  if (lines.length) {
    const res = await mail({
      to: co.replyToEmail,
      fromName: "TenPercent",
      subject: keys.some((k) => !k.key.startsWith("draft:")) ? "A claim deadline is coming up" : "Retainage requests ready to send",
      text: `${lines.join("\n\n")}\n\nReview and send: ${env().APP_URL}/jobs\n\nDates come from our state rules table and the dates you entered. They are not legal advice.`,
      idempotencyKey: `digest-${co.id}-${today}`,
    });
    // Only remember alerts that went out, so a failed email is tried again tomorrow.
    if (res.ok) await db.insert(alertSent).values(keys.map((k) => ({ ...k, companyId: co.id }))).onConflictDoNothing();
  }
  return { sent, alerts: lines.length };
}

/** Entry point for the schedule. One company failing doesn't stop the rest. */
export async function runDaily(db: Db, mail: Mailer = sendEmail, now = new Date()) {
  const companies = await db.select().from(company);
  const result = { companies: companies.length, sent: 0, alerts: 0, failed: 0 };
  for (const co of companies) {
    try {
      const r = await runCompanyDay(db, co, mail, now);
      result.sent += r.sent;
      result.alerts += r.alerts;
    } catch (e) {
      result.failed++;
      console.error(`Daily run failed for company ${co.id}`, e);
    }
  }
  return result;
}
