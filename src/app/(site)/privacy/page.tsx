import type { Metadata } from "next";
import { formatDate, isYmd } from "@/lib/dates";
import { OPERATOR, SUPPORT_EMAIL } from "../operator";
import { DraftNotice, OperatorDetails } from "../operator-details";
import styles from "../prose.module.css";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What TenPercent stores, who processes it and how to ask for deletion.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  const { effectiveDate } = OPERATOR;
  return (
    <article className={`narrow stack ${styles.prose}`}>
      <h1>Privacy policy</h1>
      <DraftNotice />
      <p className="muted">
        Effective date:{" "}
        {effectiveDate ? (isYmd(effectiveDate) ? formatDate(effectiveDate) : effectiveDate) : "not set yet"}
      </p>
      <p>
        TenPercent helps subcontractors ask general contractors (GCs) to release retainage. This page says what we store
        and why.
      </p>

      <h2>What we store</h2>
      <ul>
        <li>Your account email and name.</li>
        <li>Your company details: name, sender name, reply-to email, phone, postal address and time zone.</li>
        <li>GC names, contact names and email addresses that you give us.</li>
        <li>Job details: project names, job numbers, states, dates, invoice numbers and amounts.</li>
        <li>PDFs you upload and checklist items.</li>
        <li>The emails drafted and sent, their delivery status, and a history of activity on each job.</li>
        <li>Your plan and the identifiers Stripe gives us. We don&apos;t store card numbers.</li>
        <li>
          Technical records: your IP address and browser details with each sign-in session, and request counts used to
          block abuse.
        </li>
      </ul>
      <p>
        If you connect QuickBooks, we store the access tokens in encrypted form, the connected company&apos;s name and
        ID, and the customer, job, contact and invoice details we need to find retainage.
      </p>

      <h2>How we use it</h2>
      <p>
        To run the service: signing you in, working out dates, drafting and sending your emails, reminding you, billing,
        support and security. We don&apos;t show ads. We don&apos;t sell your data or share it for advertising.
      </p>

      <h2>Who processes it for us</h2>
      <ul>
        <li>Our hosting provider, which runs the app and keeps server logs.</li>
        <li>Our database provider, which stores the data.</li>
        <li>Resend, which sends email. It receives the recipients, message text and attachments.</li>
        <li>Stripe, which takes payments.</li>
        <li>Intuit, if you connect QuickBooks.</li>
      </ul>
      <p>
        We may also disclose data when the law requires it, to protect people or the service, or if the business is sold
        or merged. The emails you send go to the GC you choose, with a copy to you.
      </p>

      <h2>Cookies</h2>
      <p>We use one cookie to keep you signed in. We don&apos;t use advertising or tracking cookies.</p>

      <h2>How long we keep it, and deletion</h2>
      <p>
        We keep your data while your account exists. To delete your account and data, email{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> from your account address. We may keep records the law
        requires, such as billing records. We keep a scrambled code made from your sign-in email, so a new account continues
        the same free trial. Copies in backups and logs take longer to expire. Deleting our data does not
        recall emails already delivered.
      </p>

      <h2>If you are a GC contact</h2>
      <p>
        A subcontractor who works with you gave us your name and email so they could ask you about money they say is
        held. You can email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> to ask what we hold about you, to
        correct or delete it, or to stop emails to your address through TenPercent. The subcontractor may still contact
        you directly.
      </p>

      <h2>Your requests and changes</h2>
      <p>
        You can ask us for a copy of your data or to fix it. We will update this page when our practices change and tell
        account holders about important changes.
      </p>

      <h2>Contact</h2>
      <OperatorDetails />
    </article>
  );
}
