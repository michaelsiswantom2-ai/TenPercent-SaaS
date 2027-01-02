import { eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import type { Db } from "@/db";
import { blockedEmail, chaseMessage, company, contractor, project, release, type Company } from "@/db/schema";
import { approveMessage, confirmSent, reconcileJob, runCompanyDay, runDaily, sendMessage } from "@/server/chase";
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

  test("a send that may have gone out is never repeated without the sub", async () => {
    const { job, m } = await approved();
    reply = { ok: false, retry: false, unknown: true, error: "timed out" };
    await sendMessage(db, co, m.id, mail, day("2026-09-02"));
    expect((await messages())[0].status).toBe("unknown");

    reply = { ok: true, id: "re_2" };
    outbox = [];
    await reconcileJob(db, co, job.id, { now: day("2026-09-03"), redraft: true });
    await runCompanyDay(db, co, mail, day("2026-09-04"));
    expect(toGc()).toHaveLength(0);
    expect((await messages()).map((x) => x.status)).toEqual(["unknown"]);

    // The sub decides: send again...
    const again = await approveMessage(db, co.id, m.id, { subject: "S", body: "B" });
    expect((await sendMessage(db, co, again!, mail, day("2026-09-04"))).ok).toBe(true);
  });

  test("the sub can say an unconfirmed message arrived, and the chase moves on", async () => {
    const { job, m } = await approved();
    await db.update(chaseMessage).set({ status: "unknown", claimedAt: day("2026-09-02") });
    await confirmSent(db, co.id, m.id);
    expect((await messages())[0]).toMatchObject({ status: "sent", sentAt: day("2026-09-02") });
    await reconcileJob(db, co, job.id, { now: day("2026-12-01") });
    expect((await messages()).at(-1)).toMatchObject({ step: 1, status: "draft" });
  });

  test("a sender that crashed is flagged, not sent again", async () => {
    const { m } = await approved();
    await db.update(chaseMessage).set({ status: "sending", claimedAt: day("2026-09-02") }).where(eq(chaseMessage.id, m.id));
    await runCompanyDay(db, co, mail, day("2026-09-03"));
    expect(toGc()).toHaveLength(0);
    expect((await messages())[0].status).toBe("unknown");
  });

  test("an approved message with an old amount is replaced, not sent", async () => {
    const { job, m } = await approved();
    await db.insert(release).values({ companyId: co.id, projectId: job.id, amountCents: 400_000, receivedOn: "2026-09-02" });
    expect((await sendMessage(db, co, m.id, mail, day("2026-09-02"))).ok).toBe(false);
    expect(outbox).toHaveLength(0);
    const live = (await messages()).filter((x) => x.status !== "cancelled");
    expect(live).toMatchObject([{ status: "draft" }]);
    expect(live[0].body).toContain("$6,000");
  });

  test("the daily run redrafts a message an interrupted edit left behind", async () => {
    const { gc } = await seedJob(db, co.id);
    await runCompanyDay(db, co, mail, day("2026-09-02"));
    await db.update(contractor).set({ contactEmail: "new@apex.test" }).where(eq(contractor.id, gc.id));
    await runCompanyDay(db, co, mail, day("2026-09-03"));
    expect((await messages()).filter((x) => x.status === "draft")).toMatchObject([{ toEmail: "new@apex.test" }]);
  });

  test("deleting jobs doesn't reset the daily limit, and neither does sending all at once", async () => {
    const ids = [];
    for (let i = 0; i < 12; i++) {
      const { job } = await seedJob(db, co.id);
      await reconcileJob(db, co, job.id, { now: day("2026-09-02") });
      ids.push(job.id);
    }
    const all = await db.update(chaseMessage).set({ status: "approved" }).returning();
    const r = await Promise.all(all.map((m) => sendMessage(db, co, m.id, mail, day("2026-09-02"))));
    expect(r.filter((x) => x.ok)).toHaveLength(10);

    await db.delete(project).where(inArray(project.id, ids));
    const { m } = await approved();
    expect((await sendMessage(db, co, m.id, mail, day("2026-09-02"))).ok).toBe(false);
    expect((await sendMessage(db, co, m.id, mail, day("2026-09-04"))).ok).toBe(true);
  });

  test("turning auto-send off holds back what it approved", async () => {
    await db.update(company).set({ autoSend: true }).where(eq(company.id, co.id));
    const on = { ...co, autoSend: true };
    const { job } = await seedJob(db, co.id);
    await reconcileJob(db, on, job.id, { now: day("2026-09-02") });
    const [m] = await messages();
    expect(m).toMatchObject({ status: "approved", autoApproved: true });
    await db.update(company).set({ autoSend: false }).where(eq(company.id, co.id));
    expect((await sendMessage(db, on, m.id, mail, day("2026-09-02"))).ok).toBe(false);
    expect(outbox).toHaveLength(0);
    expect((await messages())[0].status).toBe("draft");
  });
});

describe("the daily run", () => {
  test("stops chases beyond the plan and says so", async () => {
    [co] = await db.update(company).set({ plan: "starter", subscriptionStatus: "active" }).where(eq(company.id, co.id)).returning();
    for (let i = 0; i < 12; i++) await seedJob(db, co.id, { name: `Job ${i}`, createdAt: new Date(2026, 0, i + 1) });
    await runCompanyDay(db, co, mail, day("2026-09-02"));
    const on = (await db.select().from(project)).filter((p) => p.chaseState === "on").map((p) => p.name);
    expect(on).toHaveLength(10);
    expect(on).not.toContain("Job 11");
    expect(outbox[0].text).toContain("Job 10, Job 11");
    outbox = [];
    await runCompanyDay(db, co, mail, day("2026-09-03"));
    expect(outbox.some((e) => e.text.includes("CHASE STOPPED"))).toBe(false);
  });

  test("says when a message is stuck, and a digest that failed goes out in the next run", async () => {
    await seedJob(db, co.id);
    await runDaily(db, mail, day("2026-09-02"));
    await db.update(chaseMessage).set({ status: "unknown" });
    outbox = [];
    reply = { ok: false, retry: false, unknown: true, error: "down" };
    await runDaily(db, mail, new Date("2026-09-03T15:00:00Z"));
    reply = { ok: true, id: "re_9" };
    await runDaily(db, mail, new Date("2026-09-03T16:00:00Z"));
    await runDaily(db, mail, new Date("2026-09-03T17:00:00Z"));
    expect(outbox).toHaveLength(2);
    expect(outbox[1].text).toContain("CHECK THIS ONE");
    expect(outbox[0].idempotencyKey).not.toBe(outbox[1].idempotencyKey);
  });

  test("out of time: sending stops, warnings still go out, and the next run finishes", async () => {
    await seedJob(db, co.id);
    await runCompanyDay(db, co, mail, day("2026-09-02"));
    await db.update(chaseMessage).set({ status: "approved" });
    outbox = [];
    expect(await runCompanyDay(db, co, mail, day("2026-11-02"), 0)).toMatchObject({ sent: 0, done: false });
    expect(outbox).toHaveLength(1);
    expect(outbox[0].text).toContain("DEADLINE");
    expect(await runCompanyDay(db, co, mail, day("2026-11-02"))).toMatchObject({ sent: 1, done: true });
  });

  test("a second run the same day only does what the first left", async () => {
    await seedCompany(db);
    const first = await runDaily(db, mail, day("2026-09-02"), 0);
    expect(first).toMatchObject({ companies: 0, left: 2 });
    expect(await runDaily(db, mail, day("2026-09-02"))).toMatchObject({ companies: 2, left: 0 });
    expect(await runDaily(db, mail, new Date("2026-09-02T19:00:00Z"))).toMatchObject({ companies: 0 });
    expect(await runDaily(db, mail, day("2026-09-03"))).toMatchObject({ companies: 2 });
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

test("warns about the owner's notice before the lien, as its own deadline", async () => {
  // Maryland: notice 120 days after Sep 1 is Dec 30; the lien is 180 days.
  await seedJob(db, co.id, { state: "MD", chaseState: "off" });
  await runCompanyDay(db, co, mail, day("2026-12-20"));
  expect(outbox).toHaveLength(1);
  expect(outbox[0].text).toContain("give the owner notice before a lien is Dec 30, 2026");
  await runCompanyDay(db, co, mail, day("2027-02-20"));
  expect(outbox[1].text).toContain("lien filing deadline is Feb 28, 2027");
});
