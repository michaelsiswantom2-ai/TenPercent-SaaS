import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import type { Db } from "@/db";
import { blockedEmail, chaseMessage, company, project, release, type Company } from "@/db/schema";
import { reconcileJob, runCompanyDay, sendMessage } from "@/server/chase";
import type { Email, Mailer, SendResult } from "@/server/email";
import { seedCompany, seedJob, testDb } from "./db";

let db: Db;
let co: Company;
let outbox: Email[];
let reply: SendResult;
const mail: Mailer = async (e) => {
  outbox.push(e);
  return reply;
};
const toGc = () => outbox.filter((e) => e.to === "lee@apex.test");
const day = (d: string) => new Date(`${d}T18:00:00Z`);
const messages = () => db.select().from(chaseMessage).orderBy(chaseMessage.createdAt);

beforeEach(async () => {
  db = await testDb();
  co = await seedCompany(db);
  outbox = [];
  reply = { ok: true, id: "re_1" };
});

describe("drafting", () => {
  test("drafts the first step once, however often it runs", async () => {
    const { job } = await seedJob(db, co.id);
    await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
    await reconcileJob(db, co, job.id, { now: day("2026-09-03") });
    expect(await messages()).toMatchObject([{ step: 0, status: "draft", toEmail: "lee@apex.test" }]);
  });

  test("approval is the default: the daily run sends nothing to the GC", async () => {
    await seedJob(db, co.id);
    await runCompanyDay(db, co, mail, day("2026-09-02"));
    expect(toGc()).toHaveLength(0);
    expect(outbox[0].to).toBe(co.replyToEmail);
  });

  test("auto-send never sends the firm steps", async () => {
    [co] = await db.update(company).set({ autoSend: true }).where(eq(company.id, co.id)).returning();
    await seedJob(db, co.id);
    for (let i = 0; i < 90; i++) await runCompanyDay(db, co, mail, new Date(day("2026-09-01").getTime() + i * 86_400_000));
    expect(toGc()).toHaveLength(3);
    expect((await messages()).at(-1)).toMatchObject({ step: 3, status: "draft" });
  });

  test("a change to the job redrafts with the new amount", async () => {
    const { job } = await seedJob(db, co.id);
    await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
    await db.insert(release).values({ companyId: co.id, projectId: job.id, amountCents: 400_000, receivedOn: "2026-09-02" });
    await reconcileJob(db, co, job.id, { now: day("2026-09-02"), redraft: true });
    const live = (await messages()).filter((m) => m.status === "draft");
    expect(live).toHaveLength(1);
    expect(live[0].body).toContain("$6,000");
  });

  test("paid in full withdraws the draft and ends the chase", async () => {
    const { job } = await seedJob(db, co.id);
    await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
    await db.insert(release).values({ companyId: co.id, projectId: job.id, amountCents: 1_000_000, receivedOn: "2026-09-02" });
    await runCompanyDay(db, co, mail, day("2026-09-03"));
    expect((await messages())[0].status).toBe("cancelled");
    expect((await db.select().from(project))[0].chaseState).toBe("off");
  });
});

describe("sending", () => {
  async function approved() {
    const { job } = await seedJob(db, co.id);
    await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
    const [m] = await db.update(chaseMessage).set({ status: "approved" }).returning();
    return { job, m };
  }

  test("two senders at once send one email", async () => {
    const { m } = await approved();
    const r = await Promise.all([1, 2, 3].map(() => sendMessage(db, co, m.id, mail, day("2026-09-02"))));
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(toGc()).toHaveLength(1);
    expect(toGc()[0]).toMatchObject({ replyTo: co.replyToEmail, idempotencyKey: `chase-${m.id}` });
  });

  test("an unapproved draft can't be sent", async () => {
    const { job } = await seedJob(db, co.id);
    await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
    expect((await sendMessage(db, co, (await messages())[0].id, mail)).ok).toBe(false);
    expect(outbox).toHaveLength(0);
  });

  test("another company can't send it", async () => {
    const { m } = await approved();
    const other = await seedCompany(db);
    expect((await sendMessage(db, other, m.id, mail)).ok).toBe(false);
    expect(outbox).toHaveLength(0);
  });

  test("payment that lands after approval stops the email", async () => {
    const { job, m } = await approved();
    await db.insert(release).values({ companyId: co.id, projectId: job.id, amountCents: 1_000_000, receivedOn: "2026-09-02" });
    expect((await sendMessage(db, co, m.id, mail, day("2026-09-02"))).ok).toBe(false);
    expect(outbox).toHaveLength(0);
  });

  test("a blocked address never gets another email, from any company", async () => {
    const { m } = await approved();
    await db.insert(blockedEmail).values({ email: "lee@apex.test", reason: "Reported as spam" });
    expect((await sendMessage(db, co, m.id, mail, day("2026-09-02"))).ok).toBe(false);
    expect(outbox).toHaveLength(0);
  });

  test("the trial has a daily send limit", async () => {
    for (let i = 0; i < 11; i++) {
      const { job } = await seedJob(db, co.id);
      await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
    }
    const all = await db.update(chaseMessage).set({ status: "approved" }).returning();
    const r = [];
    for (const m of all) r.push((await sendMessage(db, co, m.id, mail, day("2026-09-02"))).ok);
    expect(r.filter(Boolean)).toHaveLength(10);
  });

  test("an ended trial stops the email", async () => {
    const { m } = await approved();
    const ended = { ...co, trialEndsAt: day("2026-08-01") };
    expect((await sendMessage(db, ended, m.id, mail, day("2026-09-02"))).ok).toBe(false);
    expect(outbox).toHaveLength(0);
  });

  test("an outage retries, a refusal doesn't", async () => {
    const { m } = await approved();
    reply = { ok: false, retry: true, error: "down" };
    await sendMessage(db, co, m.id, mail, day("2026-09-02"));
    expect((await messages())[0]).toMatchObject({ status: "approved", attempts: 1 });
    reply = { ok: false, retry: false, error: "bad address" };
    await sendMessage(db, co, m.id, mail, day("2026-09-03"));
    expect((await messages())[0]).toMatchObject({ status: "failed", error: "bad address" });
  });

  test("a claim lost for a day is flagged, not sent again", async () => {
    const { m } = await approved();
    await db.update(chaseMessage).set({ status: "sending", claimedAt: day("2026-09-02") }).where(eq(chaseMessage.id, m.id));
    await runCompanyDay(db, co, mail, day("2026-09-03"));
    expect(toGc()).toHaveLength(0);
    expect((await messages())[0].status).toBe("failed");
  });
});

test("deadline warnings go out once per threshold, even with the chase off", async () => {
  // Ohio: 75 days from Sep 1 is Nov 15.
  await seedJob(db, co.id, { chaseState: "off" });
  await runCompanyDay(db, co, mail, day("2026-11-02"));
  await runCompanyDay(db, co, mail, day("2026-11-03"));
  expect(outbox).toHaveLength(1);
  expect(outbox[0].text).toContain("Nov 15, 2026");
});
