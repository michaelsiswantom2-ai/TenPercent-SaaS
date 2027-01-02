import { expect, test } from "vitest";
import { listJobs } from "@/server/jobs";
import { seedCompany, seedJob, testDb } from "./db";

test("a seeded job lists with its money", async () => {
  const db = await testDb();
  const co = await seedCompany(db);
  await seedJob(db, co.id);
  const [row] = await listJobs(db, co.id);
  expect(row).toMatchObject({ outstandingCents: 1_000_000, status: "owed" });
});
