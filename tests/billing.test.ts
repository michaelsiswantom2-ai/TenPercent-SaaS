import { eq, sql } from "drizzle-orm";
import Stripe from "stripe";
import { beforeEach, expect, test, vi } from "vitest";
import type { Db } from "@/db";
import { company, webhookEvent } from "@/db/schema";
import { applyStripeEvent, openPortal, startCheckout, stripeClient } from "@/server/billing";
import { seedCompany, testDb } from "./db";

process.env.STRIPE_SECRET_KEY = "sk_test_x";
process.env.STRIPE_PRICE_STARTER = "price_starter";
process.env.STRIPE_PRICE_CREW = "price_crew";

const END = 1_900_000_000;

function sub(id: string, over: { status?: string; price?: string; customer?: string; cancel_at_period_end?: boolean; metadata?: Record<string, string> } = {}) {
  return {
    id,
    customer: over.customer ?? "cus_1",
    status: over.status ?? "active",
    cancel_at: null,
    cancel_at_period_end: over.cancel_at_period_end ?? false,
    metadata: over.metadata ?? {},
    items: { data: [{ price: { id: over.price ?? "price_crew" }, current_period_end: END }] },
  };
}

/** `subs` is what Stripe currently says. */
function fakeStripe(subs: ReturnType<typeof sub>[] = []) {
  const sessions: { id: string; status: "open" | "complete" | "expired" }[] = [];
  const calls = {
    retrieve: vi.fn(async (id: string) => subs.find((s) => s.id === id)!),
    list: vi.fn(async () => ({ data: subs })),
    customer: vi.fn(async () => ({ id: "cus_new" })),
    checkout: vi.fn<(params: Stripe.Checkout.SessionCreateParams) => Promise<{ url: string }>>(async () => {
      sessions.push({ id: `cs_${sessions.length + 1}`, status: "open" });
      return { url: "https://stripe.test/checkout" };
    }),
    openSessions: vi.fn(async () => ({ data: sessions.filter((s) => s.status === "open").map((s) => ({ ...s })) })),
    expire: vi.fn(async (id: string) => {
      const session = sessions.find((s) => s.id === id)!;
      if (session.status !== "open") throw new Error("Only open sessions can be expired");
      session.status = "expired";
    }),
    session: vi.fn(async (id: string) => sessions.find((s) => s.id === id)!),
    portal: vi.fn(async () => ({ url: "https://stripe.test/portal" })),
  };
  const stripe = {
    subscriptions: { retrieve: calls.retrieve, list: calls.list },
    customers: { create: calls.customer },
    checkout: { sessions: { create: calls.checkout, list: calls.openSessions, expire: calls.expire, retrieve: calls.session } },
    billingPortal: { sessions: { create: calls.portal } },
  } as unknown as Stripe;
  return { stripe, calls, subs, sessions };
}

let n = 0;
const event = (type: string, object: object, created = 1_800_000_000, id = `evt_${++n}`) =>
  ({ id, type, created, data: { object } }) as unknown as Stripe.Event;

const load = async (db: Db, id: string) => (await db.select().from(company).where(eq(company.id, id)))[0];

let db: Db;
beforeEach(async () => {
  db = await testDb();
});

test("checkout completion writes the fetched subscription, finding the company by metadata", async () => {
  const co = await seedCompany(db);
  const { stripe } = fakeStripe([sub("sub_a")]);
  await applyStripeEvent(
    db,
    event("checkout.session.completed", { mode: "subscription", subscription: "sub_a", customer: "cus_1", client_reference_id: co.id }),
    stripe,
  );
  expect(await load(db, co.id)).toMatchObject({
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_a",
    subscriptionStatus: "active",
    plan: "crew",
    currentPeriodEnd: new Date(END * 1000),
    cancelAtPeriodEnd: false,
  });
});

test("a late event cannot roll state back, and a duplicate is ignored", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const { stripe, calls } = fakeStripe([sub("sub_a", { price: "price_starter", cancel_at_period_end: true })]);
  const newer = event("customer.subscription.updated", sub("sub_a"), 1_800_000_100);
  await applyStripeEvent(db, newer, stripe);
  await applyStripeEvent(db, event("customer.subscription.created", sub("sub_a", { status: "incomplete" }), 1_800_000_000), stripe);
  expect(await load(db, co.id)).toMatchObject({
    subscriptionStatus: "active",
    plan: "starter",
    cancelAtPeriodEnd: true,
    stripeEventAt: new Date(1_800_000_100 * 1000),
  });
  await applyStripeEvent(db, newer, stripe);
  expect(calls.retrieve).toHaveBeenCalledTimes(2);
});

test("a failed handling is not recorded, so the retry works", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const { stripe, calls } = fakeStripe([sub("sub_a")]);
  calls.retrieve.mockRejectedValueOnce(new Error("Stripe is down"));
  const e = event("customer.subscription.updated", sub("sub_a"));
  await expect(applyStripeEvent(db, e, stripe)).rejects.toThrow("Stripe is down");
  expect(await db.select().from(webhookEvent)).toEqual([]);
  await applyStripeEvent(db, e, stripe);
  expect((await load(db, co.id)).plan).toBe("crew");
});

test("deleting an old subscription leaves the active one alone", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_new", subscriptionStatus: "active", plan: "crew" });
  const other = await seedCompany(db, { stripeCustomerId: "cus_2" });
  const { stripe } = fakeStripe([sub("sub_old", { status: "canceled" }), sub("sub_new", { status: "canceled" })]);
  await applyStripeEvent(db, event("customer.subscription.deleted", sub("sub_old")), stripe);
  expect(await load(db, co.id)).toMatchObject({ stripeSubscriptionId: "sub_new", subscriptionStatus: "active" });
  await applyStripeEvent(db, event("customer.subscription.deleted", sub("sub_new")), stripe);
  expect(await load(db, co.id)).toMatchObject({ subscriptionStatus: "canceled", cancelAtPeriodEnd: false });
  expect(await load(db, other.id)).toMatchObject({ subscriptionStatus: null, plan: null });
});

test("an unknown price logs an error and keeps the plan", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1", plan: "starter" });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { stripe } = fakeStripe([sub("sub_a", { price: "price_mystery", status: "past_due" })]);
  await applyStripeEvent(db, event("customer.subscription.updated", sub("sub_a")), stripe);
  expect(await load(db, co.id)).toMatchObject({ plan: "starter", subscriptionStatus: "past_due" });
  expect(error).toHaveBeenCalled();
  error.mockRestore();
});

test("checkout creates one customer with an idempotency key and tags the company", async () => {
  const co = await seedCompany(db);
  const { stripe, calls } = fakeStripe();
  expect(await startCheckout(db, co, "starter", stripe)).toBe("https://stripe.test/checkout");
  await startCheckout(db, co, "crew", stripe);
  expect(calls.customer).toHaveBeenCalledTimes(1);
  expect(calls.customer).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: `customer-${co.id}` });
  expect(calls.checkout.mock.calls[0][0]).toMatchObject({
    mode: "subscription",
    customer: "cus_new",
    client_reference_id: co.id,
    metadata: { companyId: co.id },
    line_items: [{ price: "price_starter", quantity: 1 }],
    automatic_tax: { enabled: false },
  });
});

test("an existing subscriber is sent to the portal, even before the webhook arrives", async () => {
  const known = await seedCompany(db, { stripeCustomerId: "cus_1", subscriptionStatus: "active" });
  const lagging = await seedCompany(db, { stripeCustomerId: "cus_2" });
  const { stripe, calls } = fakeStripe([sub("sub_a")]);
  expect(await startCheckout(db, known, "crew", stripe)).toBe("https://stripe.test/portal");
  expect(await startCheckout(db, lagging, "crew", stripe)).toBe("https://stripe.test/portal");
  expect(calls.checkout).not.toHaveBeenCalled();
  await expect(openPortal(db, await seedCompany(db), stripe)).rejects.toThrow("no Stripe customer");
});

const open = (sessions: { id: string; status: string }[]) => sessions.filter((s) => s.status === "open").map((s) => s.id);

test("a second checkout expires the first, so only one can be paid", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const { stripe, calls, sessions } = fakeStripe();
  await startCheckout(db, co, "starter", stripe);
  await startCheckout(db, co, "crew", stripe);
  expect(calls.openSessions).toHaveBeenCalledWith({ customer: "cus_1", status: "open", limit: 100 });
  expect(open(sessions)).toEqual(["cs_2"]);
});

test("two checkouts at once leave one open session, created under the company's lock", async () => {
  const co = await seedCompany(db);
  const { stripe, calls, sessions } = fakeStripe();
  let tx: Db;
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, "transaction").mockImplementation((fn, config) => transaction((t) => fn((tx = t)), config));
  const locks: number[] = [];
  const create = calls.checkout.getMockImplementation()!;
  calls.checkout.mockImplementation(async (params) => {
    const { rows } = (await tx.execute(
      sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and granted and objid = hashtext(${`checkout:${co.id}`})::oid`,
    )) as unknown as { rows: { n: number }[] };
    locks.push(rows[0].n);
    return create(params);
  });
  await Promise.all([startCheckout(db, co, "starter", stripe), startCheckout(db, co, "crew", stripe)]);
  expect(locks).toEqual([1, 1]);
  expect(open(sessions)).toHaveLength(1);
});

test("a session paid while we were expiring it sends the user to the portal", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const { stripe, calls, subs, sessions } = fakeStripe();
  await startCheckout(db, co, "starter", stripe);
  calls.expire.mockImplementationOnce(async () => {
    sessions[0].status = "complete";
    subs.push(sub("sub_a"));
    throw new Error("Only open sessions can be expired");
  });
  expect(await startCheckout(db, co, "crew", stripe)).toBe("https://stripe.test/portal");
  expect(calls.checkout).toHaveBeenCalledTimes(1);
});

test("a session that stays open after a failed expiry stops the new checkout", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1" });
  const { stripe, calls, sessions } = fakeStripe();
  await startCheckout(db, co, "starter", stripe);
  calls.expire.mockRejectedValueOnce(new Error("Stripe is down"));
  await expect(startCheckout(db, co, "crew", stripe)).rejects.toThrow("Stripe is down");
  expect(calls.checkout).toHaveBeenCalledTimes(1);
  expect(open(sessions)).toEqual(["cs_1"]);
});

test("a second live subscription is reported by id, and still applied", async () => {
  const co = await seedCompany(db, { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_a", subscriptionStatus: "active" });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { stripe } = fakeStripe([sub("sub_a"), sub("sub_b", { status: "trialing" })]);
  await applyStripeEvent(db, event("customer.subscription.updated", sub("sub_a")), stripe);
  expect(error).not.toHaveBeenCalled();
  await applyStripeEvent(db, event("customer.subscription.created", sub("sub_b")), stripe);
  expect(error).toHaveBeenCalledExactlyOnceWith("Two live Stripe subscriptions for one company: sub_a and sub_b");
  expect(await load(db, co.id)).toMatchObject({ stripeSubscriptionId: "sub_b", subscriptionStatus: "trialing" });
  error.mockRestore();
});

test("the Stripe client gives up quickly, since locks are held while it works", () => {
  const stripe = stripeClient();
  expect(stripe.getApiField("timeout")).toBe(5000);
  expect(stripe.getMaxNetworkRetries()).toBe(1);
});

test("a bad webhook signature is rejected and a good one accepted", () => {
  const stripe = new Stripe("sk_test_x");
  const payload = JSON.stringify({ id: "evt_1", object: "event" });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_right" });
  expect(stripe.webhooks.constructEvent(payload, header, "whsec_right").id).toBe("evt_1");
  expect(() => stripe.webhooks.constructEvent(payload, header, "whsec_wrong")).toThrow();
});
