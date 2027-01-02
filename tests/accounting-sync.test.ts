import { and, eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Db } from "@/db";
import * as schema from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import {
  createState,
  disconnect,
  getConnection,
  ignoreJob,
  jobsToReview,
  mapJob,
  saveConnection,
  syncCompany,
  verifyState,
  recountProject,
} from "@/server/accounting/sync";
import { AccountingAuthError, type AccountingConnector, type NeutralInvoice } from "@/server/accounting/types";
import { parseCsv } from "@/domain/csv";
import { reconcileJob } from "@/server/chase";
import { importRows } from "@/server/import";
import { seedCompany, seedJob, testDb } from "./db";

const T0 = new Date("2026-10-01T12:00:00Z");
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

/** An invoice for $10,000 of work with $1,000 retainage on its own line. */
const invoice = (id: string, over: Partial<NeutralInvoice> = {}): NeutralInvoice => ({
  externalId: id,
  docNumber: `D${id}`,
  date: "2026-05-01",
  customerId: "c1",
  customerName: "Apex Builders",
  customerEmail: "ap@apex.test",
  jobName: "Mill St",
  totalCents: 900_000,
  balanceCents: 0,
  lines: [
    { amountCents: 1_000_000, description: "Work", itemName: "", accountName: "" },
    { amountCents: -100_000, description: "Retainage", itemName: "", accountName: "" },
  ],
  voided: false,
  paymentIds: [],
  lastPaymentOn: null,
  ...over,
});

/** Billed $1,000, GC paid $900. */
const shortPaid = (balanceCents: number, over: Partial<NeutralInvoice> = {}) =>
  invoice("9", {
    totalCents: 100_000,
    balanceCents,
    lines: [{ amountCents: 100_000, description: "Work", itemName: "", accountName: "" }],
    ...over,
  });

const releaseInvoice = (id: string, cents: number) =>
  invoice(id, {
    totalCents: cents,
    balanceCents: 0,
    lines: [{ amountCents: cents, description: "Retainage billing", itemName: "", accountName: "" }],
    paymentIds: ["p1"],
  });

function fakeConnector() {
  const books = {
    invoices: [] as NeutralInvoice[],
    complete: true,
    refreshed: [] as string[],
    revoked: [] as string[],
    since: [] as (Date | null)[],
    refreshError: null as Error | null,
    during: null as null | (() => Promise<void>),
  };
  const connector: AccountingConnector = {
    provider: "quickbooks",
    authorizeUrl: () => "",
    exchangeCode: async () => ({ accessToken: "a0", refreshToken: "r0", accessTokenExpiresAt: later(60) }),
    refresh: async (token) => {
      if (books.refreshError) throw books.refreshError;
      books.refreshed.push(token);
      const n = books.refreshed.length;
      return { accessToken: `a${n}`, refreshToken: `r${n}`, accessTokenExpiresAt: later(60 + n * 120) };
    },
    companyName: async () => "Ridge Books",
    fetchInvoices: async (_, since) => {
      books.since.push(since);
      await books.during?.();
      return { invoices: books.invoices, complete: books.complete };
    },
    fetchPaymentDates: async () => new Map([["p1", "2026-09-20"]]),
    revoke: async (token) => void books.revoked.push(token),
  };
  return { books, connector };
}

async function setup(db?: Db, realm = "999") {
  const database = db ?? (await testDb());
  const co = await seedCompany(database);
  const { books, connector } = fakeConnector();
  await saveConnection(database, co.id, { code: "x", externalCompanyId: realm, redirectUri: "u" }, connector);
  const sync = (minutes = 0) => syncCompany(database, co.id, { connector, now: later(minutes) });
  const jobs = () => database.select().from(schema.externalJob).where(eq(schema.externalJob.companyId, co.id));
  const match = async () => {
    const [job] = await jobs();
    return mapJob(database, co.id, job.id, {
      create: { name: "Mill St Clinic", state: "OH", sector: "private", completedOn: "2026-06-01" },
    });
  };
  const money = async () => ({
    items: await database.select().from(schema.retainageItem).where(eq(schema.retainageItem.companyId, co.id)),
    releases: await database.select().from(schema.release).where(eq(schema.release.companyId, co.id)),
  });
  return { db: database, co, books, connector, sync, jobs, match, money };
}

const everything = async (db: Db) => ({
  jobs: await db.select().from(schema.externalJob),
  invoices: await db.select().from(schema.externalInvoice),
  items: await db.select().from(schema.retainageItem),
  releases: await db.select().from(schema.release),
  messages: await db.select().from(schema.chaseMessage),
});

describe("sync", () => {
  test("finds jobs, copies money once they're matched, and changes nothing the second time", async () => {
    const { db, co, books, sync, jobs, match, money } = await setup();
    books.invoices = [invoice("1"), invoice("2", { lines: [], totalCents: 5_000, jobName: null, customerId: "c2" })];

    expect(await sync()).toEqual({ ok: true });
    expect(await jobs()).toHaveLength(1);
    expect((await money()).items).toHaveLength(0);
    const conn = (await getConnection(db, co.id))!;
    expect(await jobsToReview(db, conn)).toMatchObject([{ retainedCents: 100_000, invoiceCount: 1, bases: ["retainage_line"] }]);

    const projectId = await match();
    expect((await money()).items).toMatchObject([
      { projectId, source: "quickbooks", retainedCents: 100_000, billedCents: 1_000_000, invoiceNumber: "D1" },
    ]);
    expect(await jobsToReview(db, conn)).toEqual([]);
    const [gc] = await db.select().from(schema.contractor);
    expect(gc).toMatchObject({ name: "Apex Builders", contactEmail: "ap@apex.test" });

    const before = await everything(db);
    await sync(20);
    expect(await everything(db)).toEqual(before);
    expect((await getConnection(db, co.id))!.syncedThrough).toEqual(later(15));
    expect(books.since).toEqual([null, later(-5)]);
  });

  test("refreshes an expiring token and always keeps the newest refresh token", async () => {
    const { db, co, books, sync } = await setup();
    await sync(0);
    expect(books.refreshed).toEqual([]);
    await sync(58);
    await sync(200);
    expect(books.refreshed).toEqual(["r0", "r1"]);
    const conn = (await getConnection(db, co.id))!;
    expect(decrypt(conn.refreshTokenEnc, process.env.ENCRYPTION_KEY!)).toBe("r2");
    expect(conn.refreshTokenEnc).not.toContain("r2");
  });

  test("keeps the rotated token even when the rest of the sync fails", async () => {
    const { db, co, books, sync } = await setup();
    books.during = async () => {
      throw new Error("down");
    };
    expect(await sync(70)).toMatchObject({ ok: false });
    const conn = (await getConnection(db, co.id))!;
    expect(decrypt(conn.refreshTokenEnc, process.env.ENCRYPTION_KEY!)).toBe("r1");
    expect(conn).toMatchObject({ lockedAt: null, syncedThrough: null, lastError: expect.stringContaining("couldn't sync") });
  });

  test("a revoked connection asks the user to reconnect", async () => {
    const { db, co, books, sync } = await setup();
    books.refreshError = new AccountingAuthError("invalid_grant");
    expect(await sync(70)).toMatchObject({ ok: false });
    expect(await getConnection(db, co.id)).toMatchObject({
      status: "needs_reconnect",
      lockedAt: null,
      lastError: expect.stringContaining("sign in again"),
    });
    expect(await sync(80)).toMatchObject({ ok: false, error: expect.stringContaining("sign in again") });
  });

  test("only one sync runs at a time, and an abandoned lock expires", async () => {
    const { db, co, books, sync } = await setup();
    let second: unknown;
    books.during = async () => {
      books.during = null;
      second = await sync(1);
    };
    expect(await sync(0)).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, error: "A sync is already running." });

    await db.update(schema.accountingConnection).set({ lockedAt: later(0) }).where(eq(schema.accountingConnection.companyId, co.id));
    expect(await sync(10)).toMatchObject({ ok: false });
    expect(await sync(11)).toEqual({ ok: true });
  });

  test("a short payment that is later paid becomes a release and stops the chase", async () => {
    const { db, co, books, sync, match, money } = await setup();
    books.invoices = [shortPaid(10_000)];
    await sync();
    const projectId = await match();
    await db.update(schema.project).set({ chaseState: "on" }).where(eq(schema.project.id, projectId));
    await reconcileJob(db, co, projectId, { now: later(0) });
    expect(await db.select().from(schema.chaseMessage)).toMatchObject([{ status: "draft" }]);

    books.complete = false;
    books.invoices = [shortPaid(0, { lastPaymentOn: "2026-10-01" })];
    await sync(20);
    expect(await money()).toMatchObject({
      items: [{ retainedCents: 10_000 }],
      releases: [{ amountCents: 10_000, receivedOn: "2026-10-01", source: "quickbooks" }],
    });
    expect(await db.select().from(schema.chaseMessage)).toMatchObject([{ status: "cancelled" }]);
    const before = await everything(db);
    await sync(40);
    expect(await everything(db)).toEqual(before);
  });

  test("a voided invoice takes its rows with it but leaves hand-entered ones", async () => {
    const { db, co, books, sync, jobs, money } = await setup();
    const { job } = await seedJob(db, co.id);
    books.invoices = [shortPaid(10_000)];
    await sync();
    const [found] = await jobs();
    await mapJob(db, co.id, found.id, { projectId: job.id });
    books.complete = false;
    books.invoices = [shortPaid(0)];
    await sync(20);
    expect((await money()).releases).toHaveLength(1);

    books.invoices = [shortPaid(0, { voided: true, totalCents: 0, lines: [] })];
    await sync(40);
    const after = await money();
    expect(after.items).toMatchObject([{ source: "manual" }]);
    expect(after.releases).toEqual([]);
    expect(await db.select().from(schema.externalInvoice)).toEqual([]);
  });

  test("a full sync removes invoices that no longer exist", async () => {
    const { books, sync, match, money } = await setup();
    books.invoices = [invoice("1"), invoice("2")];
    await sync();
    await match();
    books.invoices = [invoice("2")];
    await sync(20);
    expect((await money()).items).toMatchObject([{ invoiceNumber: "D2" }]);
  });

  test("releases never exceed what is held, counting money recorded by hand", async () => {
    const { db, co, books, sync, match, money } = await setup();
    books.invoices = [invoice("1")];
    await sync();
    const projectId = await match();
    await db.insert(schema.release).values({ companyId: co.id, projectId, amountCents: 70_000, receivedOn: "2026-09-01" });

    books.invoices = [invoice("1"), releaseInvoice("2", 100_000)];
    await sync(20);
    expect((await money()).releases.map((r) => [r.source, r.amountCents, r.receivedOn])).toEqual([
      ["manual", 70_000, "2026-09-01"],
      ["quickbooks", 30_000, "2026-09-20"],
    ]);

    await db.insert(schema.release).values({ companyId: co.id, projectId, amountCents: 30_000, receivedOn: "2026-09-02" });
    await sync(40);
    expect((await money()).releases.map((r) => r.source)).toEqual(["manual", "manual"]);
  });

  test("a check typed by hand and entered in the books counts once", async () => {
    const { db, co, books, sync, match, money } = await setup();
    books.invoices = [invoice("1")];
    await sync();
    const projectId = await match();
    await db.insert(schema.release).values({ companyId: co.id, projectId, amountCents: 50_000, receivedOn: "2026-09-01" });
    books.invoices = [invoice("1"), releaseInvoice("2", 50_000)];
    await sync(20);
    expect((await money()).releases.map((r) => [r.source, r.amountCents])).toEqual([["manual", 50_000]]);

    // Taking the typed one away brings the books' one back.
    await db.delete(schema.release);
    await recountProject(db, co.id, projectId);
    expect((await money()).releases.map((r) => [r.source, r.amountCents])).toEqual([["quickbooks", 50_000]]);
  });

  test("a payment brought in from a file and from the books counts once, right away", async () => {
    const { db, co, books, sync, match, money } = await setup();
    books.invoices = [invoice("1"), releaseInvoice("2", 50_000)];
    await sync();
    const projectId = await match();
    expect((await money()).releases).toMatchObject([{ source: "quickbooks", amountCents: 50_000 }]);
    const [job] = await db.select().from(schema.project).where(eq(schema.project.id, projectId));
    const [gc] = await db.select().from(schema.contractor).where(eq(schema.contractor.id, job.contractorId));
    const { rows } = parseCsv(`GC,Job,State,Invoice,Retainage held,Retainage received\n${gc.name},${job.name},${job.state},F1,10,500\n`);
    expect(rows).toHaveLength(1);
    await importRows(db, co, rows);
    expect((await money()).releases.map((r) => [r.source, r.amountCents])).toEqual([["csv", 50_000]]);
  });

  test("an invoice already entered by hand is not counted twice", async () => {
    const { db, co, books, sync, jobs, money } = await setup();
    const { job } = await seedJob(db, co.id);
    books.invoices = [invoice("1", { docNumber: "1001" })];
    await sync();
    const [found] = await jobs();
    await mapJob(db, co.id, found.id, { projectId: job.id });
    expect((await money()).items).toMatchObject([{ source: "manual" }]);
  });
});

describe("tenant isolation", () => {
  test("one company cannot see or touch another's jobs, even with the same books", async () => {
    const a = await setup();
    const b = await setup(a.db);
    a.books.invoices = [invoice("1")];
    b.books.invoices = [invoice("1")];
    await a.sync();
    await b.sync();
    const [theirs] = await a.jobs();
    const { job: theirProject } = await seedJob(a.db, a.co.id);

    await expect(mapJob(a.db, b.co.id, theirs.id, { projectId: theirProject.id })).rejects.toThrow("couldn't find");
    const [mine] = await b.jobs();
    await expect(mapJob(a.db, b.co.id, mine.id, { projectId: theirProject.id })).rejects.toThrow("couldn't find");
    await ignoreJob(a.db, b.co.id, theirs.id);
    expect((await a.jobs())[0]).toMatchObject({ ignored: false, projectId: null });

    await b.match();
    b.books.invoices = [];
    await b.sync(20);
    expect(await a.db.select().from(schema.externalInvoice)).toMatchObject([{ companyId: a.co.id }]);
    expect((await a.money()).items).toMatchObject([{ source: "manual" }]);
  });
});

describe("disconnect", () => {
  test("revokes and forgets the tokens but keeps what was imported", async () => {
    const { db, co, books, connector, sync, match, money } = await setup();
    books.invoices = [invoice("1")];
    await sync();
    await match();
    await disconnect(db, co.id, { connector });
    expect(books.revoked).toEqual(["r0"]);
    expect(await getConnection(db, co.id)).toBeNull();
    expect((await money()).items).toHaveLength(1);

    // Different books later must not disturb what came from the first ones.
    await saveConnection(db, co.id, { code: "y", externalCompanyId: "555", redirectUri: "u" }, connector);
    books.invoices = [];
    await sync(20);
    expect((await money()).items).toHaveLength(1);
    const rows = await db
      .select()
      .from(schema.externalInvoice)
      .where(and(eq(schema.externalInvoice.companyId, co.id), eq(schema.externalInvoice.externalId, "999:1")));
    expect(rows).toHaveLength(1);
  });
});

describe("sign-in state", () => {
  test("is bound to the company, the value sent, and ten minutes", () => {
    const { state, cookie } = createState("co1", T0);
    expect(verifyState(cookie, state, "co1", later(9))).toBe(true);
    expect(verifyState(cookie, state, "co2", later(1))).toBe(false);
    expect(verifyState(cookie, "other", "co1", later(1))).toBe(false);
    expect(verifyState(cookie, state, "co1", later(10))).toBe(false);
    expect(verifyState(cookie.replace("co1", "co2"), state, "co2", later(1))).toBe(false);
    expect(verifyState("", state, "co1", later(1))).toBe(false);
  });
});
