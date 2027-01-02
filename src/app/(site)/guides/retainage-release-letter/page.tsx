import type { Metadata } from "next";
import Link from "next/link";
import styles from "../../prose.module.css";
import { CopyButton } from "./copy-button";

export const metadata: Metadata = {
  title: "Retainage release letter template",
  description:
    "Free retainage release request letters for subcontractors: a first request, a follow-up and an overdue notice. Copy, fill in and send.",
  alternates: { canonical: "/guides/retainage-release-letter" },
};

const LETTERS = [
  {
    heading: "1. Request",
    when: "Send when your work is done or on the release date.",
    copy: "Copy the request",
    text: `Subject: Retainage release for [project name]: [amount]

Hi [contact first name],

Our work on [project name] (our job [job number]) finished on [last day of work]. Our records show [amount] held in retainage.

I'm writing to request release of that amount. [Our subcontract calls for release by (date). / Delete this line if you're not sure.]

Attached: [punch list sign-off, conditional lien waiver, warranty letter, final pay application].

Is anything else needed from us? What date can we expect payment?

Thank you,
[your name]
[company]
[phone]`,
  },
  {
    heading: "2. Follow-up",
    when: "Send about two weeks later if you have no payment and no date.",
    copy: "Copy the follow-up",
    text: `Subject: Following up: [amount] retainage on [project name]

Hi [contact first name],

I wrote on [date of first request] about the [amount] in retainage on [project name], and I haven't seen payment yet.

Is anything holding it up on your side? If it's paperwork or a punch list item, tell me which one and we'll take care of it. If someone else handles this, please point me to them.

Please reply with a payment date by [date].

Thank you,
[your name]
[company]
[phone]`,
  },
  {
    heading: "3. Overdue",
    when: "Send only when you're sure the money is past due.",
    copy: "Copy the overdue notice",
    text: `Subject: Overdue retainage on [project name]: [amount]

Hi [contact first name],

The [amount] in retainage on [project name] (our job [job number]) is still unpaid. It was due on [due date] under [contract section or law you've confirmed]. I've asked about it on [dates].

Please send payment, or a written payment date, by [date one week from today]. If you're withholding any part of it, please tell me how much and why.

I'd like to settle this directly with you. If we don't have payment or a firm date by then, we'll look at the other options open to us.

Thank you,
[your name]
[company]
[phone]`,
  },
];

export default function ReleaseLetterPage() {
  return (
    <article className={`narrow stack ${styles.prose}`}>
      <nav className={styles.crumbs} aria-label="Breadcrumb">
        <Link href="/guides">Guides</Link> / Release letter template
      </nav>
      <h1>Retainage release letter template</h1>
      <p>
        Three versions, from polite to firm. Copy one and replace everything in [brackets]. These are payment requests,
        not lien notices, bond claims or any other statutory notice. They don&apos;t protect or extend any legal
        deadline.
      </p>

      {LETTERS.map((l) => (
        <section key={l.heading} className="stack">
          <h2>{l.heading}</h2>
          <p>{l.when}</p>
          <pre className={styles.letter}>{l.text}</pre>
          <CopyButton text={l.text} label={l.copy} />
        </section>
      ))}

      <h2>Before you send</h2>
      <ul>
        <li>Check the amount against your invoices. A wrong number gives the GC a reason to stall.</li>
        <li>Send it to the person who approves retainage, and copy accounts payable.</li>
        <li>Send from your own email, so replies come to you. Save a copy.</li>
        <li>Only cite a contract section or law you have read or had confirmed.</li>
        <li>Don&apos;t attach an unconditional final lien waiver before you&apos;re paid.</li>
        <li>
          Check your <Link href="/guides">state&apos;s lien and bond deadlines</Link>. If one is close, call a
          construction attorney instead of waiting for a reply.
        </li>
      </ul>
      <p>
        For timing between letters, read <Link href="/guides/how-to-collect-retainage">how to collect retainage</Link>.
      </p>
    </article>
  );
}
