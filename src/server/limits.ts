import "server-only";
import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { emailLog } from "@/db/schema";
import { hmacSha256 } from "@/lib/crypto";
import { env } from "@/lib/env";

export interface Limit {
  bucket: string;
  max: number;
  hours: number;
}

/** Takes one place in every limit, or none. Returns the limit that was full, or null. */
export async function takeSlot(db: Db, limits: Limit[], now = new Date()): Promise<Limit | null> {
  return db.transaction(async (tx) => {
    // Sorted, so two callers sharing limits can't wait on each other forever.
    for (const l of [...limits].sort((a, b) => (a.bucket < b.bucket ? -1 : 1))) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${l.bucket}))`);
      const since = new Date(now.getTime() - l.hours * 3_600_000);
      const [r] = await tx
        .select({ n: count() })
        .from(emailLog)
        .where(and(eq(emailLog.bucket, l.bucket), gt(emailLog.createdAt, since)));
      if (r.n >= l.max) return l;
    }
    await tx.insert(emailLog).values(limits.map((l) => ({ bucket: l.bucket, createdAt: now })));
    return null;
  });
}

export const clearOldSlots = (db: Db, now = new Date()) =>
  db.delete(emailLog).where(lt(emailLog.createdAt, new Date(now.getTime() - 48 * 3_600_000)));

/** Lets us recognise an address later without keeping it. */
export const emailHash = (email: string) => hmacSha256(email.trim().toLowerCase(), env().BETTER_AUTH_SECRET).toString("hex");
