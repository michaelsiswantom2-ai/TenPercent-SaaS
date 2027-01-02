import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { closeoutItem, company, contractor, retainageItem, type Contractor } from "@/db/schema";
import { DEFAULT_CLOSEOUT } from "@/domain/chase";
import { formatMoney } from "@/lib/money";
import { logActivity } from "./jobs";

/** Matches by name ignoring case. Fills in a missing contact but never overwrites one. */
export async function findOrCreateContractor(
  db: Db,
  companyId: string,
  name: string,
  contact: { contactName?: string | null; contactEmail?: string | null } = {},
): Promise<Contractor> {
  await db.insert(contractor).values({ companyId, name, ...contact }).onConflictDoNothing();
  const [gc] = await db
    .select()
    .from(contractor)
    .where(and(eq(contractor.companyId, companyId), sql`lower(${contractor.name}) = lower(${name})`));
  if (!gc.contactEmail && contact.contactEmail) {
    const [filled] = await db.update(contractor).set(contact).where(eq(contractor.id, gc.id)).returning();
    return filled;
  }
  return gc;
}

/** Every new job starts with the usual closeout paperwork. */
export async function addDefaultCloseout(db: Db, companyId: string, projectId: string) {
  await db
    .insert(closeoutItem)
    .values(DEFAULT_CLOSEOUT.map((label, sort) => ({ companyId, projectId, label, sort })));
}

/** Invoice number of the single row a job gets when it's typed in with one total. */
export const TYPED_TOTAL = "Total to date";

/** Real invoices have arrived, so the typed total would count the same money twice. */
export async function dropTypedTotal(db: Db, companyId: string, projectId: string) {
  const gone = await db
    .delete(retainageItem)
    .where(
      and(
        eq(retainageItem.companyId, companyId),
        eq(retainageItem.projectId, projectId),
        eq(retainageItem.source, "manual"),
        eq(retainageItem.invoiceNumber, TYPED_TOTAL),
      ),
    )
    .returning({ cents: retainageItem.retainedCents });
  for (const g of gone) {
    await logActivity(db, companyId, projectId, `Replaced the typed total of ${formatMoney(g.cents)} with the invoices brought in`);
  }
}

/** Row lock on the company, for checks that must not race. Run inside a transaction.
 * "No key", so it doesn't wait on a job that is adding rows for this company while we wait on that job. */
export const lockCompany = (companyId: string) => sql`select 1 from ${company} where ${company.id} = ${companyId} for no key update`;
