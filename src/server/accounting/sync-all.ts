import "server-only";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { accountingConnection } from "@/db/schema";
import { syncCompany } from "./sync";

/** Syncs every connected company. One failure doesn't stop the rest. */
export async function syncAll(db: Db) {
  const rows = await db
    .select({ companyId: accountingConnection.companyId })
    .from(accountingConnection)
    .where(eq(accountingConnection.status, "connected"));
  const result = { ok: 0, failed: 0 };
  for (const { companyId } of rows) {
    try {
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
