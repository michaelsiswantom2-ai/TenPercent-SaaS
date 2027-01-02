"use server";

import { and, eq, sum, count } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getStateRule } from "@/data/states";
import { getDb, type Db } from "@/db";
import { closeoutItem, chaseMessage, contractor, project, projectFile, release, retainageItem } from "@/db/schema";
import { CHASE_STEPS } from "@/domain/chase";
import { accessFor } from "@/domain/plans";
import { formatDate, isYmd, todayIn } from "@/lib/dates";
import { formatMoney, parseMoney } from "@/lib/money";
import type { FormState } from "@/ui/form";
import { recountProject } from "./accounting/sync";
import { approveMessage, chaseBlocker, confirmSent, countChasing, reconcileJob, sendMessage } from "./chase";
import { getJob, logActivity } from "./jobs";
import { addDefaultCloseout, findOrCreateContractor, lockCompany, TYPED_TOTAL } from "./contractors";
import { requireCompany } from "./session";

const MAX_FILE_BYTES = 3 * 1024 * 1024;
const MAX_FILES = 5;

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).optional().transform((v) => v || null);
const optionalEmail = z.union([z.literal("").transform(() => null), z.email("Enter a full email address for the GC.")]);
const optionalDate = z
  .string()
  .optional()
  .transform((v) => v || null)
  .refine((v) => v === null || isYmd(v), "Enter a real date.");
const money = (what: string) =>
  z.string().transform((v, ctx) => {
    const c = parseMoney(v);
    if (c === null || c <= 0) {
      ctx.addIssue({ code: "custom", message: `Enter ${what} as a dollar amount, like 12,500.` });
      return z.NEVER;
    }
    return c;
  });

const details = z.object({
  name: text(160).min(1, "Enter the job's name."),
  jobNumber: optionalText(60),
  state: z.string().refine((s) => getStateRule(s) !== null, "Choose the state the job is in."),
  sector: z.enum(["private", "public"]),
  contactName: optionalText(120),
  contactEmail: optionalEmail,
});
const dates = z.object({
  completedOn: optionalDate,
  contractReleaseOn: optionalDate,
  substantialCompletionOn: optionalDate,
  finalCompletionOn: optionalDate,
  gcPaidOn: optionalDate,
});

/** A wrong year here would show the lien deadline a year late. */
const FUTURE_FINISH = "The day your work finished can't be in the future. Leave it empty if you're still working.";

const fail = (e: z.ZodError): FormState => ({ error: e.issues[0].message });
const path = (id: string) => `/jobs/${id}`;

/** Loads the signed-in company and checks it owns the job. Every action below starts here. */
async function own(projectId: string) {
  const co = await requireCompany();
  const db = getDb();
  const row = await getJob(db, co.id, projectId);
  if (!row) redirect("/jobs");
  return { co, db, row };
}
const mine = (co: { id: string }, id: string) => and(eq(project.id, id), eq(project.companyId, co.id));

export async function createJob(_: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const input = details
    .extend(dates.pick({ completedOn: true, contractReleaseOn: true }).shape)
    .extend({
      gcName: text(160).min(1, "Enter the general contractor's name."),
      retained: money("the retainage held"),
    })
    .safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  if (input.data.completedOn && input.data.completedOn > todayIn(co.timezone)) return { error: FUTURE_FINISH };
  const { gcName, retained, contactName, contactEmail, ...job } = input.data;

  const id = await getDb().transaction(async (tx) => {
    const db = tx as unknown as Db;
    const gc = await findOrCreateContractor(db, co.id, gcName, { contactName, contactEmail });
    const differs = gc.contactEmail !== contactEmail && contactEmail !== null;
    const [p] = await tx
      .insert(project)
      .values({
        ...job,
        companyId: co.id,
        contractorId: gc.id,
        contactName: differs ? contactName : null,
        contactEmail: differs ? contactEmail : null,
      })
      .returning({ id: project.id });
    await tx.insert(retainageItem).values({
      companyId: co.id,
      projectId: p.id,
      invoiceNumber: TYPED_TOTAL,
      retainedCents: retained,
    });
    await addDefaultCloseout(db, co.id, p.id);
    return p.id;
  });
  redirect(path(id));
}

export async function saveDetails(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const input = details.safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  await db.update(project).set(input.data).where(mine(co, projectId));
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return { ok: "Job details saved." };
}

export async function saveDates(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const input = dates.safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  if (input.data.completedOn && input.data.completedOn > todayIn(co.timezone)) {
    return { error: FUTURE_FINISH };
  }
  // Deadlines can run from these too. Only the contract's release date may be ahead.
  const { substantialCompletionOn, finalCompletionOn, gcPaidOn } = input.data;
  if ([substantialCompletionOn, finalCompletionOn, gcPaidOn].some((d) => d && d > todayIn(co.timezone))) {
    return { error: "Only enter dates for things that have already happened. The release date in your subcontract can be in the future." };
  }
  await db.update(project).set(input.data).where(mine(co, projectId));
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return { ok: "Dates saved." };
}

export async function addInvoice(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const input = z
    .object({
      invoiceNumber: optionalText(60),
      invoicedOn: optionalDate,
      billed: z.union([z.literal("").transform(() => 0), money("the amount billed")]),
      retained: money("the retainage held"),
    })
    .safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  const { billed, retained, ...rest } = input.data;
  if (billed && retained > billed) return { error: "Retainage can't be more than the amount billed." };
  await db
    .insert(retainageItem)
    .values({ ...rest, billedCents: billed, retainedCents: retained, companyId: co.id, projectId });
  await recountProject(db, co.id, projectId);
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return { ok: "Invoice added." };
}

export async function deleteInvoice(projectId: string, itemId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  await db
    .delete(retainageItem)
    .where(and(eq(retainageItem.id, itemId), eq(retainageItem.projectId, projectId), eq(retainageItem.companyId, co.id)));
  await recountProject(db, co.id, projectId);
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return null;
}

export async function recordPayment(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db, row } = await own(projectId);
  const input = z
    .object({
      amount: money("the payment"),
      receivedOn: z.string().refine(isYmd, "Enter the day the payment arrived."),
      note: optionalText(200),
    })
    .safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  const { amount, receivedOn, note } = input.data;
  if (amount > row.outstandingCents) {
    return { error: `That's more than the ${formatMoney(row.outstandingCents)} still held. Enter only the retainage part of the check.` };
  }
  if (receivedOn > todayIn(co.timezone)) return { error: "The day the payment arrived can't be in the future." };
  await db.insert(release).values({ companyId: co.id, projectId, amountCents: amount, receivedOn, note });
  await recountProject(db, co.id, projectId);
  await logActivity(db, co.id, projectId, `${formatMoney(amount)} retainage received`);
  const paidOff = (await getJob(db, co.id, projectId))?.status === "paid";
  // A partial payment answers any earlier promise.
  await db
    .update(project)
    .set({ promisedOn: null, ...(paidOff ? { chaseState: "off" as const, pausedReason: null } : {}) })
    .where(mine(co, projectId));
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return { ok: paidOff ? "Paid in full. No more requests will go out for this job." : "Payment recorded." };
}

export async function deletePayment(projectId: string, releaseId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  await db
    .delete(release)
    .where(and(eq(release.id, releaseId), eq(release.projectId, projectId), eq(release.companyId, co.id)));
  await recountProject(db, co.id, projectId);
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return null;
}

export async function startChase(projectId: string): Promise<FormState> {
  const { co, db, row } = await own(projectId);
  const blocker = chaseBlocker(row, co);
  if (blocker) return { error: blocker };
  const started = await db.transaction(async (tx) => {
    // Lock the company row so two tabs can't both take the last slot on the plan.
    await tx.execute(lockCompany(co.id));
    const limit = accessFor(co).activeJobs;
    if (limit !== null && (await countChasing(tx as unknown as Db, co.id, projectId)) >= limit) return false;
    await tx
      .update(project)
      .set({ chaseState: "on", pausedReason: null, promisedOn: null })
      .where(mine(co, projectId));
    return true;
  });
  if (!started) return { error: "You've reached the number of jobs your plan can chase at once. Stop one, or move up a plan." };
  await logActivity(db, co.id, projectId, "Chase started");
  await reconcileJob(db, co, projectId);
  revalidatePath(path(projectId));
  return { ok: "Chase started." };
}

export async function pauseChase(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const reason = text(200).parse(String(data.get("reason") ?? "").slice(0, 200)) || null;
  await db.update(project).set({ chaseState: "paused", pausedReason: reason }).where(mine(co, projectId));
  await logActivity(db, co.id, projectId, reason ? `Chase paused: ${reason}` : "Chase paused");
  await reconcileJob(db, co, projectId);
  revalidatePath(path(projectId));
  return { ok: "Chase paused. Nothing goes out until you resume it." };
}

export async function savePromise(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const on = String(data.get("promisedOn") ?? "");
  if (!isYmd(on) || on < todayIn(co.timezone)) return { error: "Enter the day they said they'd pay, today or later." };
  await db.update(project).set({ promisedOn: on }).where(mine(co, projectId));
  await logActivity(db, co.id, projectId, `GC promised payment by ${formatDate(on)}`);
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return { ok: `Nothing will go out until two days after ${formatDate(on)}.` };
}

export async function approveAndSend(projectId: string, messageId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const input = z
    .object({
      subject: text(200).min(1, "Add a subject."),
      body: text(8000).min(1, "The message is empty."),
    })
    .safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  const id = await approveMessage(db, co.id, messageId, input.data);
  if (!id) return { error: "This request has changed since you opened it. Reload the page to see the latest." };
  const sent = await sendMessage(db, co, id);
  revalidatePath(path(projectId));
  return sent.ok ? { ok: "Sent. A copy is on its way to your inbox." } : { error: sent.error };
}

export async function markSent(projectId: string, messageId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  await confirmSent(db, co.id, messageId);
  await reconcileJob(db, co, projectId);
  revalidatePath(path(projectId));
  return null;
}

export async function skipStep(projectId: string, messageId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  const [m] = await db
    .update(chaseMessage)
    .set({ status: "skipped" })
    .where(and(eq(chaseMessage.id, messageId), eq(chaseMessage.companyId, co.id), eq(chaseMessage.status, "draft")))
    .returning({ step: chaseMessage.step });
  if (m) await logActivity(db, co.id, projectId, `${CHASE_STEPS[m.step].name} skipped`);
  await reconcileJob(db, co, projectId);
  revalidatePath(path(projectId));
  return null;
}

export async function toggleCloseout(projectId: string, itemId: string, done: boolean): Promise<FormState> {
  const { co, db } = await own(projectId);
  await db
    .update(closeoutItem)
    .set({ doneAt: done ? new Date() : null })
    .where(and(eq(closeoutItem.id, itemId), eq(closeoutItem.projectId, projectId), eq(closeoutItem.companyId, co.id)));
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return null;
}

export async function addCloseout(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const label = text(120).min(1, "Name the document or task.").safeParse(data.get("label"));
  if (!label.success) return fail(label.error);
  const [{ n }] = await db.select({ n: count() }).from(closeoutItem).where(eq(closeoutItem.projectId, projectId));
  if (n >= 30) return { error: "A job can have up to 30 closeout items." };
  await db.insert(closeoutItem).values({ companyId: co.id, projectId, label: label.data, sort: n });
  revalidatePath(path(projectId));
  return null;
}

export async function uploadFile(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const file = data.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Choose a PDF first." };
  if (file.size > MAX_FILE_BYTES) return { error: "That file is over 3 MB. Save it at a smaller size and try again." };
  const content = new Uint8Array(await file.arrayBuffer());
  if (Buffer.from(content.subarray(0, 5)).toString("latin1") !== "%PDF-") return { error: "Only PDF files can be attached." };
  const [have] = await db
    .select({ n: count(), bytes: sum(projectFile.sizeBytes) })
    .from(projectFile)
    .where(eq(projectFile.projectId, projectId));
  if (have.n >= MAX_FILES) return { error: `A job can have up to ${MAX_FILES} files. Remove one first.` };
  const name = file.name.replace(/[^\w .()-]/g, "_").slice(-120);
  await db.insert(projectFile).values({ companyId: co.id, projectId, name, sizeBytes: file.size, content });
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return { ok: `${name} will be attached to every request for this job.` };
}

export async function deleteFile(projectId: string, fileId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  await db
    .delete(projectFile)
    .where(and(eq(projectFile.id, fileId), eq(projectFile.projectId, projectId), eq(projectFile.companyId, co.id)));
  await reconcileJob(db, co, projectId, { redraft: true });
  revalidatePath(path(projectId));
  return null;
}

export async function closeJob(projectId: string, _: FormState, data: FormData): Promise<FormState> {
  const { co, db } = await own(projectId);
  const reason = String(data.get("reason") ?? "").trim().slice(0, 200) || null;
  await db
    .update(project)
    .set({ closedAt: new Date(), closedReason: reason, chaseState: "off" })
    .where(mine(co, projectId));
  await logActivity(db, co.id, projectId, reason ? `Job closed: ${reason}` : "Job closed");
  await reconcileJob(db, co, projectId);
  revalidatePath(path(projectId));
  return null;
}

export async function reopenJob(projectId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  await db.update(project).set({ closedAt: null, closedReason: null }).where(mine(co, projectId));
  revalidatePath(path(projectId));
  return null;
}

export async function deleteJob(projectId: string): Promise<FormState> {
  const { co, db } = await own(projectId);
  await db.delete(project).where(mine(co, projectId));
  redirect("/jobs");
}

export async function saveContractor(contractorId: string, _: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const db = getDb();
  const input = z
    .object({ contactName: optionalText(120), contactEmail: optionalEmail })
    .safeParse(Object.fromEntries(data));
  if (!input.success) return fail(input.error);
  const [gc] = await db
    .update(contractor)
    .set(input.data)
    .where(and(eq(contractor.id, contractorId), eq(contractor.companyId, co.id)))
    .returning({ id: contractor.id });
  if (!gc) return { error: "That contractor no longer exists." };
  const jobs = await db.select({ id: project.id }).from(project).where(and(eq(project.contractorId, gc.id), eq(project.companyId, co.id)));
  for (const j of jobs) await reconcileJob(db, co, j.id, { redraft: true });
  revalidatePath("/contractors");
  return { ok: "Contact saved." };
}
