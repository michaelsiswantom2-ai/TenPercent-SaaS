import type { Metadata } from "next";
import Link from "next/link";
import { PLANS, TRIAL_DAYS } from "@/domain/plans";
import { formatDate, isYmd } from "@/lib/dates";
import { OPERATOR } from "../operator";
import { DraftNotice, OperatorDetails } from "../operator-details";
import styles from "../prose.module.css";

export const metadata: Metadata = {
  title: "Terms of service",
  description: "The terms for using TenPercent.",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
  const { effectiveDate } = OPERATOR;
  return (
    <article className={`narrow stack ${styles.prose}`}>
      <h1>Terms of service</h1>
      <DraftNotice />
      <p className="muted">
        Effective date:{" "}
        {effectiveDate ? (isYmd(effectiveDate) ? formatDate(effectiveDate) : effectiveDate) : "not set yet"}
      </p>
      <p>
        These terms are an agreement between you, the business using TenPercent, and the operator named at the bottom of
        this page. By using TenPercent you accept them. You confirm you can accept them for your business.
      </p>

      <h2>What TenPercent does</h2>
      <p>
        TenPercent keeps track of retainage you say is owed to you, drafts emails asking a general contractor (GC) to
        release it, sends the ones you allow, and reminds you about dates.
      </p>

      <h2>You are the sender</h2>
      <p>
        Every email to a GC is sent on your behalf and in your name. It goes out from our email address, shows your name
        and company, and replies go to you. You get a copy. By default you approve each email. If you turn on automatic
        sending, you authorize us to send the earlier, non-firm emails without asking each time. The firm ones always
        need your approval.
      </p>
      <p>For every job and email you promise that:</p>
      <ul>
        <li>you have a genuine claim to the money, and the amounts, dates and names are accurate;</li>
        <li>you have the right to contact the recipient at that address;</li>
        <li>you have the right to upload and send any file you attach; and</li>
        <li>your emails follow the law and your contracts.</li>
      </ul>
      <p>
        Read each draft before you approve it. Stop the chase if a claim is disputed, paid or no longer yours to pursue.
        We may pause sending or close an account that is used to harass people, send false claims or break these terms,
        or that puts our email delivery at risk.
      </p>

      <h2>No legal advice</h2>
      <p>
        We are not a law firm and we do not give legal advice. We file no liens or bond claims and send no statutory or
        other formal legal notices. Our state rules, dates, deadlines, interest figures and letter wording may be wrong,
        incomplete or out of date, and they depend on what you enter. Verify anything that matters with a construction
        attorney. Deadline warnings are a convenience. They may not arrive, and you are responsible for your own
        deadlines.
      </p>

      <h2>No guarantee of payment</h2>
      <p>
        We can&apos;t make anyone pay you. We don&apos;t promise that an email will be delivered, read or answered, or
        that you will collect any amount. We never receive or
        hold your money from a GC.
      </p>

      <h2>Trial, subscription and cancellation</h2>
      <p>
        New accounts get a {TRIAL_DAYS}-day trial. After it, sending requires a paid plan. Current monthly prices are{" "}
        {PLANS.map((p) => `${p.name} $${p.monthly}`).join(", ")}, with different limits on the number of jobs chased at
        once. Payments are handled by Stripe. Subscriptions renew each month until you cancel. When you cancel, the plan
        stays active until the end of the period you already paid for, then sending stops. Payments already made are not
        refunded, except where the law requires it. We will tell you before a price change applies to you.
      </p>

      <h2>Your data</h2>
      <p>
        Your data stays yours. You allow us to store and use it to run the service. You can export your data, including
        after your trial or subscription ends while your account exists. How we handle data is described in our{" "}
        <Link href="/privacy">privacy policy</Link>.
      </p>

      <h2>Other services</h2>
      <p>
        If you connect QuickBooks or use other outside services, their terms apply too. We aren&apos;t responsible for
        their errors or outages.
      </p>

      <h2>The service as provided</h2>
      <p>
        TenPercent is provided as is and as available. To the extent the law allows, we disclaim implied warranties,
        including fitness for a particular purpose. The service may change, have errors or be unavailable.
      </p>

      <h2>Limit of liability</h2>
      <p>
        To the extent the law allows, we are not liable for indirect, incidental or consequential losses, including lost
        profits, unpaid retainage, or lost lien, bond or other legal rights. Our total liability for all claims about
        the service is limited to the amount you paid us in the 12 months before the event that led to the claim. Some
        places don&apos;t allow these limits, so parts may not apply to you.
      </p>

      <h2>Ending and changes</h2>
      <p>
        You can stop using TenPercent at any time. We may end the service or your account, and will give reasonable
        notice when we can so you can export your data. We may update these terms and will tell you about important
        changes. Using the service after a change takes effect means you accept it.
      </p>

      <h2>Governing law</h2>
      <p>
        {OPERATOR.governingLaw
          ? `These terms are governed by the law of ${OPERATOR.governingLaw}.`
          : "The governing law has not been added yet."}
      </p>

      <h2>Contact</h2>
      <OperatorDetails />
    </article>
  );
}
