import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, like, lt, or, sql, sum } from "drizzle-orm";
import type { Db } from "@/db";
import {
  accountingConnection,
  company,
  contractor,
  externalInvoice,
  externalJob,
  project,
  release,
  retainageItem,
  type AccountingConnection,
  type Company,
  type ExternalInvoice,
  type Provider,
  type Sector,
} from "@/db/schema";
import { todayIn, type Ymd } from "@/lib/dates";
import { decrypt, encrypt, hmacSha256, signatureMatches } from "@/lib/crypto";
import { env } from "@/lib/env";
import { reconcileJob } from "@/server/chase";
import { addDefaultCloseout, dropTypedTotal } from "@/server/contractors";
import { logActivity } from "@/server/jobs";
import { classify } from "./detect";
import { quickbooks } from "./quickbooks";
import {
  AccountingApiError,
  AccountingAuthError,
  type AccountingConnector,
  type AccountingSession,
  type NeutralInvoice,
  type TokenSet,
} from "./types";

const LOCK_MS = 10 * 60_000;
/** Re-read a few minutes so changes made while a sync ran aren't missed. */
const OVERLAP_MS = 5 * 60_000;
const REFRESH_EARLY_MS = 5 * 60_000;

const RECONNECT = "QuickBooks needs you to sign in again. Reconnect to keep your jobs up to date.";
const FAILED = "We couldn't sync with QuickBooks. Try again in a few minutes.";

const connectors: Record<Provider, () => AccountingConnector> = { quickbooks: () => quickbooks() };
export const connectorFor = (provider: Provider) => connectors[provider]();

export interface SyncDeps {
  connector?: AccountingConnector;
  now?: Date;
}

export type SyncResult = { ok: true } | { ok: false; error: string };

/**
 * Invoice and customer ids are only unique inside one set of books, so stored
 * ids carry the books' id. Connecting different books later can't collide.
 */
const keyFor = (externalCompanyId: string, id: string) => `${externalCompanyId}:${id}`;

/* ---------- Connecting ---------- */

const STATE_MS = 10 * 60_000;
const sign = (payload: string) => hmacSha256(`accounting-state:${payload}`, env().BETTER_AUTH_SECRET);

/** The `state` sent to the provider, and the signed cookie that proves we sent it. */
export function createState(companyId: string, now = new Date()) {
  const state = randomBytes(24).toString("base64url");
  const payload = `${companyId}.${state}.${now.getTime() + STATE_MS}`;
  return { state, cookie: `${payload}.${sign(payload).toString("base64")}`, maxAgeSeconds: STATE_MS / 1000 };
}

export function verifyState(cookie: string, state: string, companyId: string, now = new Date()): boolean {
  const [owner, nonce, expires, signature, ...extra] = cookie.split(".");
  if (!signature || extra.length) return false;
  if (!signatureMatches(sign(`${owner}.${nonce}.${expires}`), signature)) return false;
  const a = Buffer.from(nonce);
  const b = Buffer.from(state);
  return owner === companyId && now.getTime() < Number(expires) && a.length === b.length && timingSafeEqual(a, b);
}

const sealed = (tokens: TokenSet) => ({
  accessTokenEnc: encrypt(tokens.accessToken, env().ENCRYPTION_KEY),
  refreshTokenEnc: encrypt(tokens.refreshToken, env().ENCRYPTION_KEY),
  accessTokenExpiresAt: tokens.accessTokenExpiresAt,
});

/** Finishes sign-in. Reading the company name also proves the token belongs to those books. */
export async function saveConnection(
  db: Db,
  companyId: string,
  input: { code: string; externalCompanyId: string; redirectUri: string },
  connector: AccountingConnector = quickbooks(),
) {
  const tokens = await connector.exchangeCode(input.code, input.redirectUri);
  const name = await connector.companyName({
    accessToken: tokens.accessToken,
    externalCompanyId: input.externalCompanyId,
  });
  const values = {
    ...sealed(tokens),
    externalCompanyId: input.externalCompanyId,
    externalCompanyName: name,
    status: "connected" as const,
    syncedThrough: null,
    lockedAt: null,
    lastError: null,
  };
  await db
    .insert(accountingConnection)
    .values({ companyId, provider: connector.provider, ...values })
    .onConflictDoUpdate({ target: [accountingConnection.companyId, accountingConnection.provider], set: values });
}

export async function getConnection(db: Db, companyId: string, provider: Provider = "quickbooks") {
  const [row] = await db
    .select()
    .from(accountingConnection)
    .where(and(eq(accountingConnection.companyId, companyId), eq(accountingConnection.provider, provider)));
  return row ?? null;
}

/** Removes the connection. Retainage already imported stays. */
export async function disconnect(db: Db, companyId: string, deps: SyncDeps = {}) {
  const connector = deps.connector ?? quickbooks();
  const conn = await getConnection(db, companyId, connector.provider);
  if (!conn) return;
  try {
    await connector.revoke(decrypt(conn.refreshTokenEnc, env().ENCRYPTION_KEY));
  } catch (e) {
    // The user asked to disconnect; forgetting the tokens matters more than the provider's answer.
    console.error(`Could not revoke accounting access for company ${companyId}`, e);
  }
  await db
    .delete(accountingConnection)
    .where(and(eq(accountingConnection.id, conn.id), eq(accountingConnection.companyId, companyId)));
}

/* ---------- Syncing ---------- */

const ownConnection = (conn: AccountingConnection) =>
  and(eq(accountingConnection.id, conn.id), eq(accountingConnection.companyId, conn.companyId));

async function liveSession(
  db: Db,
  conn: AccountingConnection,
  connector: AccountingConnector,
  now: Date,
): Promise<AccountingSession> {
  const { externalCompanyId } = conn;
  if (conn.accessTokenExpiresAt.getTime() - now.getTime() > REFRESH_EARLY_MS) {
    return { externalCompanyId, accessToken: decrypt(conn.accessTokenEnc, env().ENCRYPTION_KEY) };
  }
  const tokens = await connector.refresh(decrypt(conn.refreshTokenEnc, env().ENCRYPTION_KEY));
  // Saved at once: the old refresh token may already be dead.
  await db.update(accountingConnection).set(sealed(tokens)).where(ownConnection(conn));
  return { externalCompanyId, accessToken: tokens.accessToken };
}

async function withPaymentDates(
  connector: AccountingConnector,
  session: AccountingSession,
  invoices: NeutralInvoice[],
): Promise<NeutralInvoice[]> {
  const ids = [...new Set(invoices.flatMap((i) => i.paymentIds))];
  if (!ids.length) return invoices;
  const dates = await connector.fetchPaymentDates(session, ids);
  return invoices.map((i) => {
    const paid = i.paymentIds.flatMap((id) => dates.get(id) ?? []).sort();
    return { ...i, lastPaymentOn: paid.at(-1) ?? i.lastPaymentOn };
  });
}

export async function syncCompany(db: Db, companyId: string, deps: SyncDeps = {}): Promise<SyncResult> {
  const connector = deps.connector ?? quickbooks();
  const now = deps.now ?? new Date();

  const [conn] = await db
    .update(accountingConnection)
    .set({ lockedAt: now })
    .where(
      and(
        eq(accountingConnection.companyId, companyId),
        eq(accountingConnection.provider, connector.provider),
        eq(accountingConnection.status, "connected"),
        or(isNull(accountingConnection.lockedAt), lt(accountingConnection.lockedAt, new Date(now.getTime() - LOCK_MS))),
      ),
    )
    .returning();
  if (!conn) {
    const existing = await getConnection(db, companyId, connector.provider);
    if (!existing) return { ok: false, error: "QuickBooks isn't connected." };
    return { ok: false, error: existing.status === "needs_reconnect" ? RECONNECT : "A sync is already running." };
  }

  // Only ever release the lock we took.
  const mine = and(ownConnection(conn), eq(accountingConnection.lockedAt, now));
  try {
    const [co] = await db.select().from(company).where(eq(company.id, companyId));
    const session = await liveSession(db, conn, connector, now);
    const batch = await connector.fetchInvoices(session, conn.syncedThrough);
    const invoices = await withPaymentDates(connector, session, batch.invoices);

    await db.transaction(async (tx) => {
      // Locks the row, and stops a sync that overran its lock from writing over a newer one.
      const [held] = await tx.update(accountingConnection).set({ lockedAt: now }).where(mine).returning();
      if (!held) throw new Error("Sync lock was lost");
      await store(tx, co, conn, { invoices, complete: batch.complete }, now);
      await tx
        .update(accountingConnection)
        .set({
          syncedThrough: new Date(now.getTime() - OVERLAP_MS),
          lastSyncAt: now,
          lastError: null,
          lockedAt: null,
        })
        .where(ownConnection(conn));
    });
    return { ok: true };
  } catch (e) {
    const reconnect = e instanceof AccountingAuthError;
    const error = reconnect ? RECONNECT : FAILED;
    console.error(`Accounting sync failed for company ${companyId}`, e);
    await db
      .update(accountingConnection)
      .set({
        lockedAt: null,
        lastError: error,
        ...(reconnect && { status: "needs_reconnect" as const }),
        // A rejected access token is replaced on the next try.
        ...(e instanceof AccountingApiError && e.status === 401 && { accessTokenExpiresAt: new Date(0) }),
      })
      .where(mine);
    return { ok: false, error };
  }
}

/** Saves what the invoices say, then brings every matched job up to date. */
async function store(
  db: Db,
  co: Company,
  conn: AccountingConnection,
  batch: { invoices: NeutralInvoice[]; complete: boolean },
  now: Date,
) {
  const provider = conn.provider;
  const stored = await db
    .select()
    .from(externalInvoice)
    .where(
      and(
        eq(externalInvoice.companyId, co.id),
        eq(externalInvoice.provider, provider),
        like(externalInvoice.externalId, keyFor(conn.externalCompanyId, "%")),
      ),
    );
  const previous = new Map(stored.map((s) => [s.externalId, s]));
  const before = await projectTotals(db, co.id);
  const gone: string[] = [];
  const seen = new Set<string>();

  for (const invoice of batch.invoices) {
    const key = keyFor(conn.externalCompanyId, invoice.externalId);
    seen.add(key);
    const prior = previous.get(key);
    const found = classify(invoice, prior);
    if (!found) {
      if (prior) gone.push(key);
      continue;
    }

    const jobValues = {
      customerName: invoice.customerName,
      jobName: invoice.jobName,
      ...(invoice.customerEmail && { contactEmail: invoice.customerEmail }),
    };
    const [job] = await db
      .insert(externalJob)
      .values({
        companyId: co.id,
        provider,
        externalId: keyFor(conn.externalCompanyId, invoice.customerId),
        ...jobValues,
      })
      .onConflictDoUpdate({ target: [externalJob.companyId, externalJob.provider, externalJob.externalId], set: jobValues })
      .returning();

    // With no payment date on file, keep the day we first saw the money.
    const releasedOn: Ymd | null = found.releasedCents
      ? (invoice.lastPaymentOn ??
        (prior?.releasedCents === found.releasedCents ? prior.releasedOn : null) ??
        todayIn(co.timezone, now))
      : null;
    const values = {
      externalJobId: job.id,
      docNumber: invoice.docNumber,
      invoicedOn: invoice.date,
      // A retainage line has already been taken off the total; put it back.
      billedCents: invoice.totalCents + (found.basis === "retainage_line" ? found.retainedCents : 0),
      retainedCents: found.retainedCents,
      releasedCents: found.releasedCents,
      releasedOn,
      basis: found.basis,
    };
    if (prior && (Object.keys(values) as (keyof typeof values)[]).every((k) => prior[k] === values[k])) continue;
    await db
      .insert(externalInvoice)
      .values({ companyId: co.id, provider, externalId: key, ...values, updatedAt: now })
      .onConflictDoUpdate({
        target: [externalInvoice.companyId, externalInvoice.provider, externalInvoice.externalId],
        set: { ...values, updatedAt: now },
      });
    // Moved to a customer that may not be matched: take its money off the old job.
    if (prior && prior.externalJobId !== job.id) await removeRows(db, co.id, provider, [key]);
  }

  if (batch.complete) gone.push(...stored.filter((s) => !seen.has(s.externalId)).map((s) => s.externalId));
  if (gone.length) {
    await removeRows(db, co.id, provider, gone);
    await db
      .delete(externalInvoice)
      .where(
        and(
          eq(externalInvoice.companyId, co.id),
          eq(externalInvoice.provider, provider),
          inArray(externalInvoice.externalId, gone),
        ),
      );
  }

  const mapped = await db
    .select({ id: externalJob.id, projectId: externalJob.projectId })
    .from(externalJob)
    .where(and(eq(externalJob.companyId, co.id), eq(externalJob.provider, provider), isNotNull(externalJob.projectId)));
  for (const job of new Map(mapped.map((m) => [m.projectId, m.id])).values()) await applyJob(db, co.id, job);
  await reconcileChanged(db, co, before);
}

async function removeRows(db: Db, companyId: string, source: Provider, keys: string[]) {
  for (const table of [retainageItem, release]) {
    await db
      .delete(table)
      .where(and(eq(table.companyId, companyId), eq(table.source, source), inArray(table.externalId, keys)));
  }
}

/** Retained and released by project, to tell which ones a change touched. */
async function projectTotals(db: Db, companyId: string): Promise<Map<string, string>> {
  const totals = new Map<string, string>();
  for (const [table, column] of [
    [retainageItem, retainageItem.retainedCents],
    [release, release.amountCents],
  ] as const) {
    const rows = await db
      .select({ projectId: table.projectId, total: sum(column) })
      .from(table)
      .where(eq(table.companyId, companyId))
      .groupBy(table.projectId);
    for (const r of rows) totals.set(r.projectId, `${totals.get(r.projectId) ?? ""}|${table === release ? "out" : "in"}:${r.total}`);
  }
  return totals;
}

async function reconcileChanged(db: Db, co: Company, before: Map<string, string>) {
  const after = await projectTotals(db, co.id);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(id) !== after.get(id)) await reconcileJob(db, co, id, { redraft: true });
  }
}

const invoiceNumberKey = (n: string | null) => n?.trim().toLowerCase() || null;

/**
 * Copies the synced invoices of every accounting job matched to the same project
 * as this one into the project's retainage and releases. Rows typed or imported
 * by hand are never touched, only counted. Run inside a transaction.
 */
export async function applyJob(db: Db, companyId: string, externalJobId: string) {
  const [job] = await db
    .select()
    .from(externalJob)
    .where(and(eq(externalJob.id, externalJobId), eq(externalJob.companyId, companyId)));
  if (!job?.projectId) return;
  const projectId = job.projectId;
  const source = job.provider;
  // So a payment typed during a sync is counted by whichever of the two comes second.
  await db.select({ id: project.id }).from(project).where(eq(project.id, projectId)).for("no key update");

  const invoices: ExternalInvoice[] = (
    await db
      .select({ invoice: externalInvoice })
      .from(externalInvoice)
      .innerJoin(externalJob, eq(externalJob.id, externalInvoice.externalJobId))
      .where(
        and(
          eq(externalInvoice.companyId, companyId),
          eq(externalJob.companyId, companyId),
          eq(externalJob.projectId, projectId),
          eq(externalInvoice.provider, source),
        ),
      )
      .orderBy(sql`${externalInvoice.releasedOn} nulls last`, externalInvoice.externalId)
  ).map((r) => r.invoice);
  if (!invoices.length) return;

  const items = await db
    .select()
    .from(retainageItem)
    .where(and(eq(retainageItem.companyId, companyId), eq(retainageItem.projectId, projectId)));
  const releases = await db
    .select()
    .from(release)
    .where(and(eq(release.companyId, companyId), eq(release.projectId, projectId)));
  const otherItems = items.filter((i) => i.source !== source);
  // An invoice already entered by hand or from a file must not count twice.
  const entered = new Set(otherItems.flatMap((i) => invoiceNumberKey(i.invoiceNumber) ?? []));

  let retained = otherItems.reduce((total, i) => total + i.retainedCents, 0);
  for (const inv of invoices) {
    const number = invoiceNumberKey(inv.docNumber);
    if (!inv.retainedCents || (number && entered.has(number))) {
      await db
        .delete(retainageItem)
        .where(
          and(
            eq(retainageItem.companyId, companyId),
            eq(retainageItem.source, source),
            eq(retainageItem.externalId, inv.externalId),
          ),
        );
      continue;
    }
    retained += inv.retainedCents;
    const values = {
      projectId,
      invoiceNumber: inv.docNumber,
      invoicedOn: inv.invoicedOn,
      billedCents: inv.billedCents,
      retainedCents: inv.retainedCents,
    };
    await db
      .insert(retainageItem)
      .values({ companyId, source, externalId: inv.externalId, ...values })
      .onConflictDoUpdate({
        target: [retainageItem.companyId, retainageItem.source, retainageItem.externalId],
        set: values,
      });
  }

  const releasedByHand = releases.filter((r) => r.source !== source).reduce((total, r) => total + r.amountCents, 0);
  // The same check is often typed here and entered in the books, so only count what the books have beyond it.
  const inBooks = invoices.reduce((total, inv) => total + (inv.releasedOn ? inv.releasedCents : 0), 0);
  let room = Math.max(0, Math.min(retained, inBooks) - releasedByHand);
  for (const inv of invoices) {
    const amountCents = inv.releasedOn ? Math.min(inv.releasedCents, room) : 0;
    room -= amountCents;
    if (!amountCents || !inv.releasedOn) {
      await db
        .delete(release)
        .where(and(eq(release.companyId, companyId), eq(release.source, source), eq(release.externalId, inv.externalId)));
      continue;
    }
    const values = { projectId, amountCents, receivedOn: inv.releasedOn };
    await db
      .insert(release)
      .values({ companyId, source, externalId: inv.externalId, note: "From QuickBooks", ...values })
      .onConflictDoUpdate({ target: [release.companyId, release.source, release.externalId], set: values });
  }
}

/** Re-counts the books against payments typed by hand. Call after adding or removing one. */
export async function recountProject(db: Db, companyId: string, projectId: string) {
  await db.transaction(async (tx) => {
    const [job] = await tx
      .select({ id: externalJob.id })
      .from(externalJob)
      .where(and(eq(externalJob.companyId, companyId), eq(externalJob.projectId, projectId)))
      .limit(1);
    if (job) await applyJob(tx, companyId, job.id);
  });
}

/* ---------- Matching ---------- */

export interface NewJob {
  name: string;
  state: string;
  sector: Sector;
  completedOn: Ymd | null;
}

export type MapTarget = { projectId: string } | { create: NewJob };

/** Matches an accounting job to a TenPercent job and brings its money across. */
export async function mapJob(db: Db, companyId: string, externalJobId: string, target: MapTarget): Promise<string> {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(externalJob)
      .where(and(eq(externalJob.id, externalJobId), eq(externalJob.companyId, companyId)))
      .for("update");
    if (!job) throw new MatchError("We couldn't find that QuickBooks job.");
    if (job.projectId) throw new MatchError("That job is already matched.");
    const [co] = await tx.select().from(company).where(eq(company.id, companyId));
    const before = await projectTotals(tx, companyId);

    let projectId: string;
    if ("projectId" in target) {
      const [owned] = await tx
        .select({ id: project.id })
        .from(project)
        .where(and(eq(project.id, target.projectId), eq(project.companyId, companyId)));
      if (!owned) throw new MatchError("We couldn't find that job.");
      projectId = owned.id;
    } else {
      await tx
        .insert(contractor)
        .values({ companyId, name: job.customerName, contactEmail: job.contactEmail })
        .onConflictDoNothing();
      const [gc] = await tx
        .select()
        .from(contractor)
        .where(and(eq(contractor.companyId, companyId), sql`lower(${contractor.name}) = lower(${job.customerName})`));
      const [created] = await tx
        .insert(project)
        .values({ companyId, contractorId: gc.id, ...target.create })
        .returning();
      await addDefaultCloseout(tx, companyId, created.id);
      projectId = created.id;
    }

    await tx
      .update(externalJob)
      .set({ projectId, ignored: false })
      .where(and(eq(externalJob.id, job.id), eq(externalJob.companyId, companyId)));
    await dropTypedTotal(tx, companyId, projectId);
    await applyJob(tx, companyId, job.id);
    await logActivity(tx, companyId, projectId, `Matched to ${jobLabel(job)} in QuickBooks`);
    await reconcileChanged(tx, co, before);
    return projectId;
  });
}

/** A matching problem, worded for the user. */
export class MatchError extends Error {}

export const jobLabel = (job: { customerName: string; jobName: string | null }) =>
  job.jobName ? `${job.customerName}: ${job.jobName}` : job.customerName;

export async function ignoreJob(db: Db, companyId: string, externalJobId: string) {
  await db
    .update(externalJob)
    .set({ ignored: true })
    .where(and(eq(externalJob.id, externalJobId), eq(externalJob.companyId, companyId), isNull(externalJob.projectId)));
}

/** Jobs found in the connected books that the user hasn't matched or ignored. */
export async function jobsToReview(db: Db, conn: AccountingConnection) {
  const rows = await db
    .select({ job: externalJob, invoice: externalInvoice })
    .from(externalJob)
    .innerJoin(externalInvoice, eq(externalInvoice.externalJobId, externalJob.id))
    .where(
      and(
        eq(externalJob.companyId, conn.companyId),
        eq(externalInvoice.companyId, conn.companyId),
        eq(externalJob.provider, conn.provider),
        like(externalJob.externalId, keyFor(conn.externalCompanyId, "%")),
        isNull(externalJob.projectId),
        eq(externalJob.ignored, false),
      ),
    )
    .orderBy(externalJob.customerName, externalJob.jobName, externalJob.id);
  const byJob = new Map<string, { job: (typeof rows)[number]["job"]; invoices: ExternalInvoice[] }>();
  for (const { job, invoice } of rows) {
    const entry = byJob.get(job.id) ?? { job, invoices: [] };
    entry.invoices.push(invoice);
    byJob.set(job.id, entry);
  }
  return [...byJob.values()].map(({ job, invoices }) => ({
    job,
    invoiceCount: invoices.length,
    retainedCents: invoices.reduce((total, i) => total + i.retainedCents, 0),
    bases: [...new Set(invoices.map((i) => i.basis))],
  }));
}

/** Every connection to the given books, across companies. Only for verified webhooks. */
export async function companiesConnectedTo(db: Db, provider: Provider, externalCompanyIds: string[]) {
  if (!externalCompanyIds.length) return [];
  const rows = await db
    .select({ companyId: accountingConnection.companyId })
    .from(accountingConnection)
    .where(
      and(
        eq(accountingConnection.provider, provider),
        inArray(accountingConnection.externalCompanyId, externalCompanyIds),
      ),
    );
  return rows.map((r) => r.companyId);
}
