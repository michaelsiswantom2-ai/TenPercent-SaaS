/**
 * Prices live here and in Stripe, nowhere else. To change one: create a new
 * Price in Stripe, point the env var at it, and update `monthly`.
 */
export const PLANS = [
  { id: "starter", name: "Starter", monthly: 79, activeJobs: 10, env: "STRIPE_PRICE_STARTER" },
  { id: "crew", name: "Crew", monthly: 129, activeJobs: 30, env: "STRIPE_PRICE_CREW" },
  { id: "company", name: "Company", monthly: 199, activeJobs: null, env: "STRIPE_PRICE_COMPANY" },
] as const;

export type PlanId = (typeof PLANS)[number]["id"];
export const TRIAL_DAYS = 30;

export interface BillingState {
  trialEndsAt: Date;
  subscriptionStatus: string | null;
  plan: string | null;
}

export interface Access {
  /** Can chase emails go out? Reading and exporting data is always allowed. */
  canSend: boolean;
  state: "trial" | "active" | "past_due" | "ended";
  /** Jobs that may be chased at once. null = no limit. */
  activeJobs: number | null;
  trialDaysLeft: number | null;
}

export function accessFor(c: BillingState, now: Date = new Date()): Access {
  const plan = PLANS.find((p) => p.id === c.plan);
  // Stripe keeps retrying a failed card for a while; don't stop someone's chase over it.
  if (plan && (c.subscriptionStatus === "active" || c.subscriptionStatus === "trialing" || c.subscriptionStatus === "past_due")) {
    return {
      canSend: true,
      state: c.subscriptionStatus === "past_due" ? "past_due" : "active",
      activeJobs: plan.activeJobs,
      trialDaysLeft: null,
    };
  }
  const left = Math.ceil((c.trialEndsAt.getTime() - now.getTime()) / 86_400_000);
  if (left > 0) return { canSend: true, state: "trial", activeJobs: null, trialDaysLeft: left };
  return { canSend: false, state: "ended", activeJobs: 0, trialDaysLeft: 0 };
}
