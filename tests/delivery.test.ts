import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import type { Db } from "@/db";
import { activity, blockedEmail, chaseMessage, project } from "@/db/schema";
import { applyDelivery, verifySvix } from "@/server/delivery";
import { seedCompany, seedJob, testDb } from "./db";

const key = Buffer.from("a-webhook-signing-key");
const secret = `whsec_${key.toString("base64")}`;
const now = new Date("2026-10-01T12:00:00Z");
const ts = (offset = 0) => String(now.getTime() / 1000 + offset);
const sign = (id: string, t: string, body: string) => `v1,${createHmac("sha256", key).update(`${id}.${t}.${body}`).digest("base64")}`;

test("verifies the Svix signature and timestamp", () => {
  const check = (t: string, signature: string, body = "{}") => verifySvix({ id: "msg_1", timestamp: t, signature }, body, secret, now);
  expect(check(ts(), sign("msg_1", ts(), "{}"))).toBe(true);
  expect(check(ts(), `v1,AAAA ${sign("msg_1", ts(), "{}")}`)).toBe(true);
  expect(check(ts(), sign("msg_1", ts(), "{}"), '{"x":1}')).toBe(false);
  expect(check(ts(), sign("msg_2", ts(), "{}"))).toBe(false);
  expect(check(ts(), sign("msg_1", ts(), "{}").replace("v1,", "v2,"))).toBe(false);
  expect(check(ts(), "garbage")).toBe(false);
  for (const ok of [-300, 300]) expect(check(ts(ok), sign("msg_1", ts(ok), "{}"))).toBe(true);
  for (const stale of [-301, 301]) expect(check(ts(stale), sign("msg_1", ts(stale), "{}"))).toBe(false);
  expect(verifySvix({ id: null, timestamp: ts(), signature: "v1,x" }, "{}", secret, now)).toBe(false);
});

let db: Db;
let projectId: string;

beforeEach(async () => {
  db = await testDb();
  const co = await seedCompany(db);

  projectId = (await seedJob(db, co.id)).job.id;
  await db.insert(chaseMessage).values({
    companyId: co.id,
    projectId,
    step: 1,
    status: "sent",
    sentAt: now,
    providerId: "em_1",
    dueOn: "2026-10-01",
    toEmail: "lee@apex.test",
    subject: "s",
    body: "b",
  });
});

const report = (type: string, to: string[] = ["lee@apex.test"]) => ({ type, data: { email_id: "em_1", to } });
const state = async () => ({
  delivery: (await db.select().from(chaseMessage).where(eq(chaseMessage.providerId, "em_1")))[0].delivery,
  job: (await db.select().from(project).where(eq(project.id, projectId)))[0],
});

test("a bounce from the GC's address pauses the chase and logs it", async () => {
  await applyDelivery(db, "a", report("email.bounced", ["LEE@apex.test"]));
  const s = await state();
  expect(s.delivery).toBe("bounced");
  expect(s.job).toMatchObject({
    chaseState: "paused",
    pausedReason: "The email to lee@apex.test bounced. Fix the GC's address, then resume.",
  });
  expect(await db.select().from(activity)).toHaveLength(1);
});

test("a bounce for the cc address changes nothing", async () => {
  await applyDelivery(db, "a", report("email.bounced", ["dana@ridge.test"]));
  const s = await state();
  expect(s.delivery).toBeNull();
  expect(s.job.chaseState).toBe("on");
});

test("delivered never erases a bounce, and a redelivered bounce does not pause again", async () => {
  await applyDelivery(db, "a", report("email.delivered"));
  expect((await state()).delivery).toBe("delivered");
  await applyDelivery(db, "b", report("email.bounced"));
  await applyDelivery(db, "c", report("email.delivered"));
  expect((await state()).delivery).toBe("bounced");
  await db.update(project).set({ chaseState: "on", pausedReason: null });
  await applyDelivery(db, "b", report("email.bounced"));
  expect((await state()).job.chaseState).toBe("on");
});

test("a bounce for an address since corrected does not pause", async () => {
  await db.update(project).set({ contactEmail: "new@apex.test" });
  await applyDelivery(db, "a", report("email.bounced"));
  const s = await state();
  expect(s.delivery).toBe("bounced");
  expect(s.job.chaseState).toBe("on");
});

test("a spam complaint pauses the chase and blocks the address; unrelated events are ignored", async () => {
  await applyDelivery(db, "a", report("email.opened"));
  await applyDelivery(db, "b", { type: "email.bounced", data: { email_id: "other", to: ["lee@apex.test"] } });
  expect((await state()).delivery).toBeNull();
  await applyDelivery(db, "c", report("email.complained"));
  await applyDelivery(db, "d", report("email.delivered"));
  const s = await state();
  expect(s.delivery).toBe("complained");
  expect(s.job.chaseState).toBe("paused");
  expect(await db.select().from(blockedEmail)).toHaveLength(1);
});
