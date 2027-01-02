import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { chaseMessage, contractor, project, release, retainageItem } from "@/db/schema";
import { parseCsv } from "@/domain/csv";
import { reconcileJob } from "@/server/chase";
import { TYPED_TOTAL } from "@/server/contractors";
import { importRows } from "@/server/import";
import { seedCompany, testDb } from "./db";

const head = "GC,GC email,Job,State,Day work finished,Invoice,Amount billed,Retainage held,Retainage received";
const rowsOf = (...lines: string[]) => parseCsv([head, ...lines].join("\n")).rows;
const file = () =>
  rowsOf(
    "Apex,lee@apex.test,Clinic,OH,9/1/2026,1001,1000,100,25",
    "APEX,,clinic,OH,,,500,50,",
    "Apex,,Clinic,OH,,,500,50,",
  );

const snapshot = async (db: Awaited<ReturnType<typeof testDb>>) => ({
  gcs: await db.select().from(contractor),
  jobs: await db.select().from(project),
  items: await db.select().from(retainageItem),
  releases: await db.select().from(release),
});

test("importing the same file twice changes nothing", async () => {
  const db = await testDb();
  const co = await seedCompany(db);
  expect(await importRows(db, co, file())).toMatchObject({ contractorsAdded: 1, jobsAdded: 1, invoicesAdded: 3, paymentsAdded: 1 });
  const first = await snapshot(db);
  expect(first.releases[0]).toMatchObject({ amountCents: 2500, receivedOn: "2026-09-01", source: "csv" });

  const again = await importRows(db, co, file());
  expect(Object.values(again).every((n) => n === 0)).toBe(true);
  expect(await snapshot(db)).toEqual(first);
});

test("a corrected amount updates in place, and an explicit 0 withdraws a payment", async () => {
  const db = await testDb();
  const co = await seedCompany(db);
  await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,1000,100,25"));
  const counts = await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,,175,40"));
  expect(counts).toMatchObject({ invoicesAdded: 0, invoicesUpdated: 1, paymentsUpdated: 1 });
  let s = await snapshot(db);
  expect(s.items).toHaveLength(1);
  expect(s.items[0]).toMatchObject({ retainedCents: 17500, billedCents: 100_000 });
  expect(s.releases.map((r) => r.amountCents)).toEqual([4000]);

  await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,,175,"));
  expect((await snapshot(db)).releases).toHaveLength(1);
  await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,,175,0"));
  s = await snapshot(db);
  expect(s.releases).toEqual([]);
});

test("does not count an invoice already entered by hand", async () => {
  const db = await testDb();
  const co = await seedCompany(db);
  await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,1000,100,"));
  await db.update(retainageItem).set({ source: "manual", externalId: null });
  expect(await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,1000,100,"))).toMatchObject({ skipped: 1, invoicesAdded: 0 });
  expect((await snapshot(db)).items).toHaveLength(1);
});

test("keeps companies apart", async () => {
  const db = await testDb();
  const a = await seedCompany(db);
  const b = await seedCompany(db);
  await importRows(db, a, file());
  const mine = await db.select().from(retainageItem).where(eq(retainageItem.companyId, a.id));
  expect(await importRows(db, b, rowsOf("Apex,,Clinic,OH,,1001,1000,999,"))).toMatchObject({ contractorsAdded: 1, jobsAdded: 1, invoicesAdded: 1 });
  expect(await db.select().from(retainageItem).where(eq(retainageItem.companyId, a.id))).toEqual(mine);
});

test("redrafts the request on a chased job only when something changed", async () => {
  const db = await testDb();
  const co = await seedCompany(db);
  const line = (held: number) => rowsOf(`Apex,lee@apex.test,Clinic,OH,9/1/2026,1001,1000,${held},`);
  await importRows(db, co, line(100));
  const [job] = await db.update(project).set({ chaseState: "on" }).returning();
  await reconcileJob(db, co, job.id);
  const before = await db.select().from(chaseMessage);
  expect(before).toHaveLength(1);

  await importRows(db, co, line(100));
  expect(await db.select().from(chaseMessage)).toEqual(before);

  await importRows(db, co, line(200));
  const after = await db.select().from(chaseMessage);
  expect(after.map((m) => m.status).sort()).toEqual(["cancelled", "draft"]);
});

test("itemised invoices replace a typed total instead of doubling it", async () => {
  const db = await testDb();
  const co = await seedCompany(db);
  const [gc] = await db.insert(contractor).values({ companyId: co.id, name: "Apex" }).returning();
  const [job] = await db.insert(project).values({ companyId: co.id, contractorId: gc.id, name: "Clinic", state: "OH" }).returning();
  await db.insert(retainageItem).values({ companyId: co.id, projectId: job.id, invoiceNumber: TYPED_TOTAL, retainedCents: 15_000 });
  await importRows(db, co, rowsOf("Apex,,Clinic,OH,,1001,1000,100,", "Apex,,Clinic,OH,,1002,500,50,"));
  expect((await db.select().from(retainageItem)).map((i) => i.retainedCents).sort()).toEqual([10_000, 5_000].sort());
});
