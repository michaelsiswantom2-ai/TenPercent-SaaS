import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import Stripe from "stripe";
import type { Db } from "@/db";
import { company, webhookEvent, type Company } from "@/db/schema";
import { PLANS, type PlanId } from "@/domain/plans";
import { env } from "@/lib/env";

export function stripeClient(): Stripe {
  const key = env().STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  return new Stripe(key);
}

/** Subscriptions Stripe is still billing or trying to bill. Changes to these go through the portal. */
const LIVE = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);
export const isSubscribed = (status: string | null) => status !== null && LIVE.has(status);

const freshCompany = async (db: Db, id: string) => (await db.select().from(company).where(eq(company.id, id)))[0];

/** Returns the Stripe page to send the user to. */
export async function startCheckout(db: Db, co: Company, planId: PlanId, stripe: Stripe = stripeClient()): Promise<string> {
  const plan = PLANS.find((p) => p.id === planId)!;
  const price = env()[plan.env];
  if (!price) throw new Error(`${plan.env} is not set`);

  const current = await freshCompany(db, co.id);
  if (isSubscribed(current.subscriptionStatus) && current.stripeCustomerId) return openPortal(db, co, stripe);

  let customer = current.stripeCustomerId;
  if (customer) {
    // Our record lags behind until the webhook arrives; ask Stripe so nobody pays twice.
    const { data } = await stripe.subscriptions.list({ customer, status: "all", limit: 20 });
    if (data.some((s) => isSubscribed(s.status))) return openPortal(db, co, stripe);
  } else {
    const created = await stripe.customers.create(
      { name: co.name, email: co.replyToEmail, metadata: { companyId: co.id } },
      { idempotencyKey: `customer-${co.id}` },
    );
    await db.update(company).set({ stripeCustomerId: created.id }).where(and(eq(company.id, co.id), isNull(company.stripeCustomerId)));
    customer = (await freshCompany(db, co.id)).stripeCustomerId!;
  }

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: co.id,
    metadata: { companyId: co.id },
    subscription_data: { metadata: { companyId: co.id } },
    line_items: [{ price, quantity: 1 }],
    automatic_tax: { enabled: false },
    success_url: `${env().APP_URL}/billing?done=1`,
    cancel_url: `${env().APP_URL}/billing`,
  });
  if (!session.url) throw new Error("Stripe returned a checkout session without a URL");
  return session.url;
}

export async function openPortal(db: Db, co: Company, stripe: Stripe = stripeClient()): Promise<string> {
  const { stripeCustomerId } = await freshCompany(db, co.id);
  if (!stripeCustomerId) throw new Error("This company has no Stripe customer yet");
  const session = await stripe.billingPortal.sessions.create({ customer: stripeCustomerId, return_url: `${env().APP_URL}/billing` });
  return session.url;
}

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));

/** What an event is about, or null for events we don't act on. */
function subjectOf(event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object;
      return {
        subscriptionId: s.mode === "subscription" ? idOf(s.subscription) : null,
        customerId: idOf(s.customer),
        companyId: s.metadata?.companyId ?? s.client_reference_id,
      };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const s = event.data.object;
      return { subscriptionId: s.id, customerId: idOf(s.customer), companyId: s.metadata?.companyId };
    }
    default:
      return null;
  }
}

export async function applyStripeEvent(db: Db, event: Stripe.Event, stripe: Stripe): Promise<void> {
  const subject = subjectOf(event);
  if (!subject?.subscriptionId) return;
  const { subscriptionId, customerId, companyId } = subject;

  await db.transaction(async (tx) => {
    // Rolled back with everything else if handling fails, so Stripe's retry is processed.
    const fresh = await tx
      .insert(webhookEvent)
      .values({ id: `stripe:${event.id}` })
      .onConflictDoNothing()
      .returning();
    if (!fresh.length) return;

    // The row lock makes events for one company fetch and write one at a time, so an older read can't land last.
    let [co] = customerId ? await tx.select().from(company).where(eq(company.stripeCustomerId, customerId)).for("update") : [];
    if (!co && companyId) [co] = await tx.select().from(company).where(eq(company.id, companyId)).for("update");
    if (!co) {
      console.error(`Stripe event ${event.id}: no company for customer ${customerId}`);
      return;
    }

    // Events arrive out of order, so write what Stripe says now rather than what the event says.
    const sub = await stripe.subscriptions.retrieve(subscriptionId);

    // A replaced or abandoned subscription must not take over from the one being paid for.
    if (co.stripeSubscriptionId && co.stripeSubscriptionId !== sub.id && isSubscribed(co.subscriptionStatus) && !isSubscribed(sub.status)) {
      return;
    }

    const priced = sub.items.data.map((item) => ({ item, plan: PLANS.find((p) => env()[p.env] === item.price.id) }));
    const match = priced.find((p) => p.plan);
    if (!match) console.error(`Stripe subscription ${sub.id} has no price we know; plan left as ${co.plan}`);
    // In this API version the billing period belongs to each subscription item, not the subscription.
    const periodEnd = (match ?? priced[0])?.item.current_period_end;
    const ending = sub.status !== "canceled" && (sub.cancel_at_period_end || sub.cancel_at !== null);
    const end = (ending ? sub.cancel_at : null) ?? periodEnd;
    const eventAt = new Date(event.created * 1000);

    await tx
      .update(company)
      .set({
        stripeCustomerId: idOf(sub.customer),
        stripeSubscriptionId: sub.id,
        subscriptionStatus: sub.status,
        plan: match?.plan?.id ?? co.plan,
        currentPeriodEnd: end ? new Date(end * 1000) : null,
        cancelAtPeriodEnd: ending,
        stripeEventAt: co.stripeEventAt && co.stripeEventAt > eventAt ? co.stripeEventAt : eventAt,
      })
      .where(eq(company.id, co.id));
  });
}
