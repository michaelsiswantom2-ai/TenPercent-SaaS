import type { Metadata } from "next";
import Link from "next/link";
import { CHASE_STEPS } from "@/domain/chase";
import { PLANS, TRIAL_DAYS } from "@/domain/plans";
import { STEP_COPY } from "@/ui/job-bits";
import s from "./site.module.css";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const WHEN = [
  "The day your work finishes. Says what's done, attaches your paperwork, and asks what else they need.",
  "The day retainage is due under your contract or the state's rule. Asks for a payment date.",
  "Two weeks later. Asks what's holding it up, and offers to fix it.",
  "A month after it was due, or sooner if a lien or bond deadline is close. Asks for payment or a written date within 7 days.",
  "Your last ask before you consider other options. It always waits for your approval.",
];

export default function Home() {
  return (
    <>
      <section className={`wrap ${s.hero}`}>
        <div className="stack" style={{ "--gap": "var(--s5)" } as React.CSSProperties}>
          <h1>You finished the job. Get the last 10% paid.</h1>
          <p className={s.lead}>
            TenPercent emails the general contractor for your retainage, on schedule and a little firmer each time, until
            they pay. You approve what goes out, and replies come straight to you.
          </p>
          <div className="row">
            <Link className="btn" href="/sign-in">Start free for {TRIAL_DAYS} days</Link>
            <span className="muted small">No card needed</span>
          </div>
        </div>

        <div className={s.pad} role="img" aria-label="A sample release request, with a follow-up, an overdue notice and a final request stacked behind it">
          <div className={`${s.sheet} ${s.under} copy-canary`} style={{ "--n": 1 } as React.CSSProperties}>Follow-up</div>
          <div className={`${s.sheet} ${s.under} copy-pink`} style={{ "--n": 2 } as React.CSSProperties}>Overdue notice</div>
          <div className={`${s.sheet} ${s.under} copy-goldenrod`} style={{ "--n": 3 } as React.CSSProperties}>Final request</div>
          <div className={`${s.sheet} ${s.top}`}>
            <header>
              <span className="strong">Retainage release for Mill Street Clinic: $18,400</span>
              <span className="small muted">From Dana at Ridge Electric, to Lee at Apex Builders</span>
            </header>
            <p>Hi Lee,</p>
            <p>I&apos;m writing to request release of the $18,400 in retainage on Mill Street Clinic. Our subcontract calls for release by Oct 1, 2026.</p>
            <p>Done on our side: final lien waiver, punch list signed off and warranty letter.</p>
            <p>Could you let me know what date we can expect payment?</p>
            <p>Thank you,<br />Dana</p>
          </div>
        </div>
      </section>

      <section className={s.band}>
        <div className={`wrap ${s.split}`}>
          <h2>Your lien rights can run out before the money is even due</h2>
          <div className="stack">
            <p>
              In many states the time to file a lien starts on your last day of work, not the day the GC owes you. Wait
              politely for the whole project to wrap up and your leverage may already be gone.
            </p>
            <div className={s.clock}>
              <div className={s.track}>
                <span>Time to file a lien</span>
                <span>Still waiting, no lien left</span>
              </div>
              <p className="small muted">Example: a 75-day lien period, with retainage released 120 days after you finish.</p>
            </div>
            <p>
              TenPercent shows both dates for each job, moves the firm requests up when a deadline is close, and warns you
              before it passes. <Link href="/guides">Look up your state</Link>.
            </p>
          </div>
        </div>
      </section>

      <section className={`wrap ${s.section} stack`} style={{ "--gap": "var(--s5)" } as React.CSSProperties}>
        <h2>Five requests, each one firmer</h2>
        <ol className={s.steps}>
          {CHASE_STEPS.map((step, i) => (
            <li key={step.key} className={`copy-${STEP_COPY[i]}`}>
              <span className="strong">{step.name}</span>
              <span>{WHEN[i]}</span>
            </li>
          ))}
        </ol>
        <p>Record a payment and it stops. If the GC promises a date, it waits until two days after.</p>
      </section>

      <section className={s.band}>
        <div className={`wrap ${s.split}`}>
          <h2>Every GC&apos;s holdback in one list you own</h2>
          <div className="stack">
            <p>
              GC portals only show you their own jobs. TenPercent shows what every GC is holding, how old it is, and how
              long each one usually takes to pay.
            </p>
            <p>
              Type jobs in or upload a spreadsheet. One check that covers 40 invoices is one entry, because payments are
              recorded against the job.
            </p>
          </div>
        </div>
      </section>

      <section className={`wrap ${s.section}`} id="price">
        <div className={s.split}>
          <div className="stack">
            <h2>Price</h2>
            <p>Free for {TRIAL_DAYS} days. Cancel any time, and export your data whenever you like.</p>
            <p><Link className="btn" href="/sign-in">Start free</Link></p>
          </div>
          <table className={s.price}>
            <caption className="visually-hidden">Plans</caption>
            <thead><tr><th>Plan</th><th>Jobs being chased at once</th><th className="num">A month</th></tr></thead>
            <tbody>
              {PLANS.map((p) => (
                <tr key={p.id}>
                  <td className="strong">{p.name}</td>
                  <td>{p.activeJobs ? `Up to ${p.activeJobs}` : "No limit"}</td>
                  <td className={`num ${s.amount}`}>${p.monthly}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
