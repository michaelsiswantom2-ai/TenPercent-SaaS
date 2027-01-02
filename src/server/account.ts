import "server-only";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import type { Db } from "@/db";
import { company, user, type Company } from "@/db/schema";
import { env } from "@/lib/env";
import { disconnect } from "./accounting/sync";
import type { AccountingConnector } from "./accounting/types";
import { expireOpenCheckouts, isSubscribed, stripeClient, withCheckoutLock } from "./billing";

const CANCEL_FIRST = "Cancel your plan on the Plan page first, so you aren't charged again.";
const UNCHECKED = "We couldn't check your plan just now. Try again in a minute.";

export interface CloseDeps {
  stripe?: Stripe;
  connector?: AccountingConnector;
}

/** Why the account has to stay for now, or null if nothing will be charged again. */
async function stillPaying(co: Company, deps: CloseDeps): Promise<string | null> {
  const customer = co.stripeCustomerId;
  if (!customer || !env().STRIPE_SECRET_KEY) {
    return isSubscribed(co.subscriptionStatus) && !co.cancelAtPeriodEnd ? CANCEL_FIRST : null;
  }
  try {
    const stripe = deps.stripe ?? stripeClient();
    // Expired before the check, so a session paid just now still shows up in it.
    await expireOpenCheckouts(stripe, customer);
    const { data } = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    const renewing = data.some((s) => isSubscribed(s.status) && !s.cancel_at_period_end && !s.cancel_at);
    return renewing ? CANCEL_FIRST : null;
  } catch (e) {
    console.error(`Could not check Stripe before closing company ${co.id}`, e);
    return UNCHECKED;
  }
}

/** Returns an error message for the user, or null once the account is deleted. */
export async function closeAccount(db: Db, co: Company, deps: CloseDeps = {}): Promise<string | null> {
  // The checkout lock stops another tab opening a new payment page while we delete.
  return withCheckoutLock(db, co.id, async (tx) => {
    const [current] = await tx.select().from(company).where(eq(company.id, co.id));
    if (!current) return null;
    const blocked = await stillPaying(current, deps);
    if (blocked) return blocked;
    // Logs and carries on if QuickBooks won't revoke.
    await disconnect(tx, co.id, { connector: deps.connector });
    await tx.delete(user).where(eq(user.id, current.ownerId));
    return null;
  });
}
