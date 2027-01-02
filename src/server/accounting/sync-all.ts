import "server-only";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { accountingConnection } from "@/db/schema";
import { syncCompany } from "./sync";

/** Synced this recently is fresh enough; lets a second run go straight to what's left. */
const FRESH_MS = 2 * 3_600_000;

/** Syncs every connected company, least recently tried first. One failure doesn't stop the rest. */
export async function syncAll(db: Db, stopAt = Infinity) {
  const rows = await db
    .select({ id: accountingConnection.id, companyId: accountingConnection.companyId })
    .from(accountingConnection)
    .where(
      and(
        eq(accountingConnection.status, "connected"),
        or(isNull(accountingConnection.lastSyncAt), lt(accountingConnection.lastSyncAt, new Date(Date.now() - FRESH_MS))),
      ),
    )
    .orderBy(sql`${accountingConnection.lastAttemptAt} asc nulls first`);
  const result = { ok: 0, failed: 0, left: 0 };
  for (const [i, { id, companyId }] of rows.entries()) {
    if (Date.now() > stopAt) {
      result.left = rows.length - i;
      console.error(`Accounting sync ran out of time with ${result.left} companies left`);
      break;
    }
    try {
      await db.update(accountingConnection).set({ lastAttemptAt: new Date() }).where(eq(accountingConnection.id, id));
      const r = await syncCompany(db, companyId);
      if (r.ok) result.ok++;
      else result.failed++;
    } catch (e) {
      result.failed++;
      console.error(`Accounting sync failed for company ${companyId}`, e);
    }
  }
  return result;
}
