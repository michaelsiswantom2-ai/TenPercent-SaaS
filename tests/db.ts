import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "@/db";
import * as schema from "@/db/schema";

/** A fresh in-memory Postgres with the real migrations applied. */
export async function testDb(): Promise<Db> {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  return db as unknown as Db;
}

/** One signed-up company. */
export async function seedCompany(db: Db, over: Partial<typeof schema.company.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await db.insert(schema.user).values({ id, name: "Dana", email: `${id}@sub.test` });
  const [co] = await db
    .insert(schema.company)
    .values({
      ownerId: id,
      name: "Ridge Electric",
      senderName: "Dana Reyes",
      replyToEmail: "dana@ridge.test",
      trialEndsAt: new Date("2100-01-01"),
      ...over,
    })
    .returning();
  return co;
}

/** A finished job with retainage held on one invoice. */
export async function seedJob(
  db: Db,
  companyId: string,
  over: Partial<typeof schema.project.$inferInsert> = {},
  retainedCents = 1_000_000,
) {
  const [gc] = await db
    .insert(schema.contractor)
    .values({ companyId, name: `Apex ${crypto.randomUUID().slice(0, 6)}`, contactName: "Lee Park", contactEmail: "lee@apex.test" })
    .returning();
  const [job] = await db
    .insert(schema.project)
    .values({ companyId, contractorId: gc.id, name: "Mill St Clinic", state: "OH", completedOn: "2026-09-01", chaseState: "on", ...over })
    .returning();
  await db.insert(schema.retainageItem).values({
    companyId,
    projectId: job.id,
    invoiceNumber: "1001",
    billedCents: retainedCents * 10,
    retainedCents,
  });
  return { gc, job };
}
