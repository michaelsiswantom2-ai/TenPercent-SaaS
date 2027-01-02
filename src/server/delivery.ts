import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
import { blockedEmail, chaseMessage, company, project, webhookEvent } from "@/db/schema";
import { CHASE_STEPS } from "@/domain/chase";
import { hmacSha256, signatureMatches } from "@/lib/crypto";
import { reconcileJob } from "./chase";
import { getJob, logActivity } from "./jobs";

const TOLERANCE_MS = 5 * 60_000;

export interface SvixHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

export function verifySvix(headers: SvixHeaders, body: string, secret: string, now: Date = new Date()): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() - Number(timestamp) * 1000) > TOLERANCE_MS) return false;
  const expected = hmacSha256(`${id}.${timestamp}.${body}`, Buffer.from(secret.replace(/^whsec_/, ""), "base64"));
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    return version === "v1" && Boolean(value) && signatureMatches(expected, value);
  });
}

const OUTCOMES = { "email.delivered": "delivered", "email.bounced": "bounced", "email.complained": "complained" } as const;

const eventSchema = z.object({
  type: z.enum(["email.delivered", "email.bounced", "email.complained"]),
  data: z.object({ email_id: z.string(), to: z.union([z.string(), z.array(z.string())]) }),
});

/** Applies one verified webhook. `eventId` is the svix-id, which stays the same across redeliveries. */
export async function applyDelivery(db: Db, eventId: string, payload: unknown): Promise<void> {
  const parsed = eventSchema.safeParse(payload);
  if (!parsed.success) return;
  const { email_id, to } = parsed.data.data;
  const outcome = OUTCOMES[parsed.data.type];
  const recipients = [to].flat().map((a) => a.trim().toLowerCase());

  const paused = await db.transaction(async (tx) => {
    const [msg] = await tx.select().from(chaseMessage).where(eq(chaseMessage.providerId, email_id)).for("update");
    if (!msg || !recipients.includes(msg.toEmail.trim().toLowerCase())) return null;

    // Without this, a redelivered bounce would pause a chase the sub has since resumed.
    const fresh = await tx
      .insert(webhookEvent)
      .values({ id: `resend:${eventId}` })
      .onConflictDoNothing()
      .returning();
    if (!fresh.length) return null;

    // Bad news is never overwritten by "delivered", and a bounce outranks a complaint.
    if (msg.delivery === "bounced" || (msg.delivery === "complained" && outcome === "delivered")) return null;
    await tx.update(chaseMessage).set({ delivery: outcome }).where(eq(chaseMessage.id, msg.id));
    if (outcome === "complained") {
      await tx
        .insert(blockedEmail)
        .values({ email: msg.toEmail.toLowerCase(), reason: "Reported as spam" })
        .onConflictDoNothing();
    }
    if (outcome === "delivered") return null;

    const row = await getJob(tx, msg.companyId, msg.projectId);
    // A late bounce for an address that has since been fixed shouldn't stop anything.
    if (!row || row.job.chaseState !== "on" || row.to.email?.trim().toLowerCase() !== msg.toEmail.trim().toLowerCase()) return null;
    const why =
      outcome === "bounced"
        ? `The email to ${msg.toEmail} bounced. Fix the GC's address, then resume.`
        : `${msg.toEmail} marked the request as spam. Call them, or add another contact and resume.`;
    await tx
      .update(project)
      .set({ chaseState: "paused", pausedReason: why })
      .where(and(eq(project.id, msg.projectId), eq(project.companyId, msg.companyId)));
    await logActivity(tx, msg.companyId, msg.projectId, `${CHASE_STEPS[msg.step].name} to ${msg.toEmail} ${outcome === "bounced" ? "bounced" : "was reported as spam"}. Chase paused.`);
    return { companyId: msg.companyId, projectId: msg.projectId };
  });

  if (paused) {
    const [co] = await db.select().from(company).where(eq(company.id, paused.companyId));
    // Withdraws any unsent message still addressed to the bad address.
    await reconcileJob(db, co, paused.projectId);
  }
}
