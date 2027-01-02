import type { Metadata } from "next";
import Link from "next/link";
import { TRIAL_DAYS } from "@/domain/plans";
import styles from "../../prose.module.css";

export const metadata: Metadata = {
  title: "How to collect retainage as a subcontractor",
  description:
    "Practical steps for a subcontractor to get retainage released: records, closeout paperwork, follow-up timing, deadlines and when to call an attorney.",
  alternates: { canonical: "/guides/how-to-collect-retainage" },
};

export default function CollectRetainagePage() {
  return (
    <article className={`narrow stack ${styles.prose}`}>
      <nav className={styles.crumbs} aria-label="Breadcrumb">
        <Link href="/guides">Guides</Link> / How to collect retainage
      </nav>
      <h1>How to collect retainage as a subcontractor</h1>
      <p>
        Your work is done, the GC is still holding 5 to 10 percent, and nobody is in a hurry but you. Here is how to get
        it released without burning the relationship. This is general advice, not legal advice.
      </p>

      <h2>1. Know what is held and since when</h2>
      <p>Make one list of every job with money held. For each job, write down:</p>
      <ul>
        <li>The GC, the project name and your job number.</li>
        <li>Every invoice or pay application that had retainage taken out, and the amount.</li>
        <li>Any retainage already paid back.</li>
        <li>Your last day of work or material delivery on the job.</li>
        <li>What your subcontract says about release, word for word.</li>
        <li>Whether the job is private or public, and which state it is in.</li>
      </ul>
      <p>
        Read the release clause closely. It may tie your money to your own work, to completion of the whole project, or
        to the owner paying the GC. Those can be many months apart. If it depends on the owner paying, ask the GC whether
        that has happened.
      </p>

      <h2>2. Check your lien and bond deadlines now</h2>
      <p className="note warn">
        This is the part that catches subs. Lien and bond claim deadlines usually run from your last day of work, or from
        completion of the project. They do not wait for your retainage to come due. They can pass <strong>before</strong>{" "}
        the money is even owed to you.
      </p>
      <p>
        Say your contract releases retainage when the whole project closes out, and you finished early in the job. By the
        time release comes around, your right to file a lien may be gone. You can still ask for the money, but you have
        lost your strongest backup.
      </p>
      <p>
        Private jobs usually rely on a mechanics lien. Public property generally can&apos;t be liened, so the backup is a
        claim on the payment bond. Some states also require an early notice, sent near the start of your work, or you
        have no rights later. Deadlines differ a lot by state. Look up yours in our{" "}
        <Link href="/guides">state guides</Link>, then confirm it with an attorney. Federal jobs follow federal law, not
        state law.
      </p>

      <h2>3. Finish your paperwork first</h2>
      <p>Do not give anyone an easy reason to sit on your check. Before or right after you finish, gather:</p>
      <ul>
        <li>The punch list, signed off, or an email confirming it is complete.</li>
        <li>Your final pay application or retainage invoice.</li>
        <li>The lien waiver the GC asks for.</li>
        <li>Your warranty letter.</li>
        <li>As-builts, operation and maintenance manuals, and any training or spare parts you owe.</li>
        <li>Lien waivers from your own suppliers and subs, if your contract requires them.</li>
      </ul>
      <p>
        Be careful with waivers. A conditional waiver takes effect when you are paid. An unconditional waiver can give up
        your rights the moment you sign it. Don&apos;t sign an unconditional final waiver until the money has cleared.
        Some states require specific waiver forms.
      </p>

      <h2>4. Find the right person</h2>
      <p>
        The project manager often has to approve the release. Accounts payable often cuts the check. Ask early: &quot;Who
        approves retainage on this job, and who pays it?&quot; Get both names and emails. If the project manager has moved
        to another job, ask who took over. If you hear nothing, go up a level to the project executive or the owner of
        the GC.
      </p>

      <h2>5. Follow up on a steady schedule</h2>
      <p>
        One email that says &quot;checking in&quot; is easy to ignore. A calm, regular schedule is harder to ignore. This
        is the one TenPercent uses:
      </p>
      <ol>
        <li>
          <strong>When your work is done.</strong> Send your closeout packet. State the amount held. Ask what else they
          need and when they expect to release it.
        </li>
        <li>
          <strong>On the release date.</strong> Ask for payment and a date.
        </li>
        <li>
          <strong>About 2 weeks later.</strong> Ask what is holding it up. Offer to fix any paperwork or punch item.
        </li>
        <li>
          <strong>About a month after the release date.</strong> Say plainly that it is overdue. Ask for payment or a
          written date within a week. Ask them to list anything they are withholding and why.
        </li>
        <li>
          <strong>A final request.</strong> Give a clear last date, and say you will look at your other options after it.
        </li>
      </ol>
      <p>
        If a lien or bond deadline is close, don&apos;t wait on this schedule. Talk to an attorney right away. A promise
        to pay doesn&apos;t move a legal deadline unless the law says it does, so don&apos;t let one run while you wait.
      </p>

      <h2>6. Put it in writing</h2>
      <p>Phone calls are fine for finding out what is wrong. Follow each one with a short email that covers:</p>
      <ul>
        <li>The project and your job number.</li>
        <li>The exact amount held.</li>
        <li>The date your work finished.</li>
        <li>The contract clause or rule you are relying on, if you are sure of it.</li>
        <li>What you have already sent.</li>
        <li>The date you want an answer.</li>
        <li>What they told you on the phone.</li>
      </ul>
      <p>
        Stick to facts. Don&apos;t threaten things you won&apos;t or can&apos;t do. Keep every reply. Our{" "}
        <Link href="/guides/retainage-release-letter">release letter template</Link> gives you three versions to start
        from.
      </p>

      <h2>When to call a construction attorney</h2>
      <ul>
        <li>A lien or bond claim deadline is coming up, or you aren&apos;t sure when it is.</li>
        <li>The GC disputes your work or sends a backcharge.</li>
        <li>You are told payment depends on the owner paying, and it isn&apos;t happening.</li>
        <li>The GC or owner is in financial trouble or files bankruptcy.</li>
        <li>You are asked to sign a release that gives up more than the money being paid.</li>
        <li>The final request date passes with no payment.</li>
      </ul>
      <p>
        With $10,000 to $100,000 on the line, a short consultation early is often money well spent. Bring your
        subcontract, invoices, waivers and emails.
      </p>

      <h2>QuickBooks tips</h2>
      <ul>
        <li>
          Track retainage in its own &quot;Retainage receivable&quot; account, not mixed into regular receivables. A
          common setup is a negative retainage line on each progress invoice, mapped to that account. Ask your bookkeeper
          to set it up.
        </li>
        <li>Use a separate job or project for each site, so held money adds up by job.</li>
        <li>
          Money parked in that account won&apos;t show on your normal aging report. Review the account every month, or it
          gets forgotten.
        </li>
        <li>When release is due, bill it with a retainage invoice so it shows as money owed with a date.</li>
        <li>
          One check often covers many invoices. Match the check to the release invoice or to each original invoice, and
          note which ones it paid. If it is short, find out which items were left out before you close anything.
        </li>
      </ul>

      <h2>Let something else keep the schedule</h2>
      <p>
        TenPercent keeps this list, drafts each follow-up and warns you about the deadlines it can work out. You stay the
        sender. It is not a law firm and it files no liens.
      </p>
      <p>
        <Link href="/sign-in" className="btn">
          Start your {TRIAL_DAYS}-day trial
        </Link>
      </p>
    </article>
  );
}
