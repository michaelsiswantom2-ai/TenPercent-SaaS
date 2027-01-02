import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db";
import * as schema from "@/db/schema";
import { env } from "@/lib/env";
import { closeAccount } from "@/server/account";
import { saveConnection } from "@/server/accounting/sync";
import type { AccountingConnector } from "@/server/accounting/types";
import { startCheckout } from "@/server/billing";
import { seedCompany, seedJob, testDb } from "./db";

process.env.STRIPE_SECRET_KEY = "sk_test_x";
process.env.STRIPE_PRICE_STARTER = "price_starter";

const CANCEL_FIRST = "Cancel your plan on the Plan page first, so you aren't charged again.";
const UNCHECKED = "We couldn't check your plan just now. Try again in a minute.";

type Sub = { status: string; cancel_at_period_end?: boolean; cancel_at?: number | null };

function fakeStripe(subs: Sub[] = [], openIds: string[] = []) {
  const calls = {
    list: vi.fn(async () => ({ data: subs.map((s) => ({ cancel_at: null, cancel_at_period_end: false, ...s })) })),
    openSessions: vi.fn(async () => ({ data: openIds.map((id) => ({ id })) })),
    expire: vi.fn<(id: string) => Promise<void>>(async () => {}),
    session: vi.fn(async () => ({ status: "open" })),
  };
  const stripe = {
    subscriptions: { list: calls.list },
    checkout: { sessions: { list: calls.openSessions, expire: calls.expire, retrieve: calls.session } },
  } as unknown as Stripe;
  return { stripe, calls };
}

const fakeConnector = () => {
  const revoke = vi.fn<(token: string) => Promise<void>>(async () => {});
  const connector = {
    provider: "quickbooks",
    revoke,
    exchangeCode: async () => ({ accessToken: "access", refreshToken: "refresh", accessTokenExpiresAt: new Date("2100-01-01") }),
    companyName: async () => "Books",
  } as unknown as AccountingConnector;
  return { connector, revoke };
};

const owners = async (db: Db, id: string) => db.select().from(schema.user).where(eq(schema.user.id, id));

let db: Db;
beforeEach(async () => {
  db = await testDb();
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("closing deletes the owner and everything under them, and revokes QuickBooks", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const other = await seedCompany(db);
  await seedJob(db, co.id);
  const { connector, revoke } = fakeConnector();
  await saveConnection(db, co.id, { code: "c", externalCompanyId: "9", redirectUri: "r" }, connector);
  const { stripe, calls } = fakeStripe([{ status: "canceled" }, { status: "incomplete_expired" }], ["cs_1", "cs_2"]);

  expect(await closeAccount(db, co, { stripe, connector })).toBeNull();

  expect(calls.list).toHaveBeenCalledWith({ customer: "cus_1", status: "all", limit: 100 });
  expect(calls.expire.mock.calls).toEqual([["cs_1"], ["cs_2"]]);
  expect(revoke).toHaveBeenCalledExactlyOnceWith("refresh");
  expect(await owners(db, co.ownerId)).toEqual([]);
  expect((await db.select().from(schema.company)).map((c) => c.id)).toEqual([other.id]);
  expect(await db.select().from(schema.project)).toEqual([]);
  expect(await db.select().from(schema.accountingConnection)).toEqual([]);
});

test.each(["active", "trialing", "past_due", "unpaid", "paused"])(
  "a %s subscription in Stripe blocks closing, whatever our record says",
  async (status) => {
    const co = await seedCompany(db, { stripeCustomerId: "cus_1", subscriptionStatus: "canceled" });
    const { connector, revoke } = fakeConnector();
    await saveConnection(db, co.id, { code: "c", externalCompanyId: "9", redirectUri: "r" }, connector);
    expect(await closeAccount(db, co, { stripe: fakeStripe([{ status }]).stripe, connector })).toBe(CANCEL_FIRST);
    expect(revoke).not.toHaveBeenCalled();
    expect(await owners(db, co.ownerId)).toHaveLength(1);
  },
);

test.each([{ cancel_at_period_end: true }, { cancel_at: 1_900_000_000 }])(
  "a subscription already set to end (%o) does not block, even if our record lags",
  async (ending) => {
    const co = await seedCompany(db, { stripeCustomerId: "cus_1", subscriptionStatus: "active" });
    expect(await closeAccount(db, co, { stripe: fakeStripe([{ status: "active", ...ending }]).stripe })).toBeNull();
    expect(await owners(db, co.ownerId)).toEqual([]);
  },
);

test("the customer id is read fresh, not taken from the caller's copy", async () => {
  const stale = await seedCompany(db);
  await db.update(schema.company).set({ stripeCustomerId: "cus_1" }).where(eq(schema.company.id, stale.id));
  expect(await closeAccount(db, stale, { stripe: fakeStripe([{ status: "active" }]).stripe })).toBe(CANCEL_FIRST);
});

describe("when Stripe can't be reached, nothing is deleted", () => {
  test.each(["openSessions", "expire", "list"] as const)("failing at %s", async (step) => {
    const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { connector, revoke } = fakeConnector();
    await saveConnection(db, co.id, { code: "c", externalCompanyId: "9", redirectUri: "r" }, connector);
    const { stripe, calls } = fakeStripe([], ["cs_1"]);
    calls[step].mockRejectedValue(new Error("Stripe is down"));
    expect(await closeAccount(db, co, { stripe, connector })).toBe(UNCHECKED);
    expect(revoke).not.toHaveBeenCalled();
    expect(await owners(db, co.ownerId)).toHaveLength(1);
    expect(error).toHaveBeenCalled();
  });
});

test("a failed QuickBooks revoke is logged and doesn't block closing", async () => {
  const co = await seedCompany(db);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { connector, revoke } = fakeConnector();
  await saveConnection(db, co.id, { code: "c", externalCompanyId: "9", redirectUri: "r" }, connector);
  revoke.mockRejectedValue(new Error("QuickBooks is down"));
  expect(await closeAccount(db, co, { connector })).toBeNull();
  expect(await owners(db, co.ownerId)).toEqual([]);
  expect(error).toHaveBeenCalled();
});

test("without Stripe configured, our own record decides", async () => {
  const key = env().STRIPE_SECRET_KEY;
  env().STRIPE_SECRET_KEY = undefined;
  try {
    const paying = await seedCompany(db, { stripeCustomerId: "cus_1", subscriptionStatus: "unpaid" });
    const ending = await seedCompany(db, { stripeCustomerId: "cus_2", subscriptionStatus: "active", cancelAtPeriodEnd: true });
    expect(await closeAccount(db, paying)).toBe(CANCEL_FIRST);
    expect(await closeAccount(db, ending)).toBeNull();
  } finally {
    env().STRIPE_SECRET_KEY = key;
  }
});

test("a checkout started while the account is closing creates no payment page", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const { stripe } = fakeStripe();
  // The fake has no sessions.create, so reaching it would fail with a different error.
  const [closed, checkout] = await Promise.allSettled([
    closeAccount(db, co, { stripe }),
    startCheckout(db, co, "starter", stripe),
  ]);
  expect(closed).toEqual({ status: "fulfilled", value: null });
  expect(checkout.status).toBe("rejected");
});
