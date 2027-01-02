import type { Metadata } from "next";
import { accessFor, PLANS } from "@/domain/plans";
import { formatDate, todayIn } from "@/lib/dates";
import { env, features } from "@/lib/env";
import { isSubscribed } from "@/server/billing";
import { requireCompany } from "@/server/session";
import { ActionForm, Submit } from "@/ui/form";
import { choosePlan, managePlan } from "./actions";

export const metadata: Metadata = { title: "Plan" };

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const co = await requireCompany();
  const { done } = await searchParams;
  const access = accessFor(co);
  const online = features().billing;
  const subscribed = isSubscribed(co.subscriptionStatus);
  const plan = PLANS.find((p) => p.id === co.plan);
  const periodEnd = co.currentPeriodEnd && formatDate(todayIn(co.timezone, co.currentPeriodEnd));
  const days = access.trialDaysLeft;

  const status =
    access.state === "trial"
      ? `You're on the free trial with ${days} ${days === 1 ? "day" : "days"} left.`
      : access.state === "past_due"
        ? `Your last payment for the ${plan?.name} plan didn't go through. Update your card to keep your requests going out.`
        : access.state === "active"
          ? co.cancelAtPeriodEnd && periodEnd
            ? `Your ${plan?.name} plan is ending on ${periodEnd}.`
            : `Your ${plan?.name} plan is active.`
          : subscribed
            ? "Your subscription isn't being paid, so no requests are going out."
            : "You don't have a plan, so no requests are going out.";

  return (
    <div className="stack">
      <h1>Your plan</h1>
      {done === "1" && (
        <p className="note good" role="status">
          Thank you. Your plan may take a minute to show here.
        </p>
      )}
      <p className="strong">{status}</p>
      {!online && (
        <p className="note">
          Online payment isn&apos;t switched on yet. Email <a href={`mailto:${env().SUPPORT_EMAIL}`}>{env().SUPPORT_EMAIL}</a> and we&apos;ll set
          you up.
        </p>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Plan</th>
              <th className="num">Price a month</th>
              <th>Jobs chased at once</th>
              <th>
                <span className="visually-hidden">Choose</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {PLANS.map((p) => (
              <tr key={p.id}>
                <td className="strong">{p.name}</td>
                <td className="num">${p.monthly}</td>
                <td>{p.activeJobs === null ? "No limit" : `Up to ${p.activeJobs}`}</td>
                <td className="num">
                  {subscribed && p.id === co.plan ? (
                    <span className="tag">Your plan</span>
                  ) : (
                    online &&
                    !subscribed && (
                      <ActionForm action={choosePlan} className="">
                        <input type="hidden" name="plan" value={p.id} />
                        <Submit className="btn slim">Choose {p.name}</Submit>
                      </ActionForm>
                    )
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {online && co.stripeCustomerId && (
        <ActionForm action={managePlan}>
          <p>
            <Submit className={subscribed ? "btn" : "btn quiet"}>{subscribed ? "Change plan, card or cancel" : "See past invoices"}</Submit>
          </p>
        </ActionForm>
      )}
    </div>
  );
}
