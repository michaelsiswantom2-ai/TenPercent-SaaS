import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { StateRule } from "@/data/state-rule";
import { guideStates, getStateBySlug, stateSlug } from "@/data/states";
import { TRIAL_DAYS } from "@/domain/plans";
import { formatDate } from "@/lib/dates";
import styles from "../../prose.module.css";
import { SITE_URL } from "../../site-url";

type Props = { params: Promise<{ state: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return guideStates().map((r) => ({ state: stateSlug(r) }));
}

const title = (rule: StateRule) => `${rule.name} retainage rules for subcontractors`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const rule = getStateBySlug((await params).state);
  if (!rule) notFound();
  return {
    title: title(rule),
    description: `${rule.name} retainage for subcontractors: how much can be held, when it's due, late interest, and lien and bond claim deadlines.`,
    alternates: { canonical: `/guides/${stateSlug(rule)}` },
    ...(rule.confidence === "low" ? { robots: { index: false } } : {}),
  };
}

const CONFIDENCE: Record<StateRule["confidence"], string> = {
  high: "We checked these rules against the statute text.",
  medium: "These rules rest partly on secondary sources, not only the statute text. Check them before you rely on them.",
  low: "Our research on this state is thin or conflicting.",
};

const TRIGGER: Record<NonNullable<StateRule["private"]["releaseTrigger"]>, string> = {
  sub_completion: "your own work is finished and accepted",
  substantial_completion: "the whole project is substantially complete",
  final_completion: "the whole project is finally complete and accepted",
  gc_receives_payment: "the GC is paid the retainage by the owner",
  other: "an event described below",
};

const DEADLINE_TRIGGER: Record<NonNullable<StateRule["lien"]["trigger"]>, string> = {
  sub_last_furnishing: "your last day of work or materials on the job",
  project_completion: "completion of the project",
  other: "an event described below",
};

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

function capAnswer({ capPercent }: StateRule["private"]) {
  if (capPercent === null) return "We didn't find a cap that applies.";
  if (capPercent === 0) return "The cap is 0%.";
  return `Up to ${capPercent}%.`;
}

function releaseAnswer({ releaseDays, releaseTrigger }: StateRule["private"]) {
  if (releaseDays === null) return "We didn't find a fixed period that applies.";
  if (!releaseTrigger) return `The period is ${days(releaseDays)}. See the note below for when it starts.`;
  if (releaseDays === 0) return `Due when ${TRIGGER[releaseTrigger]}.`;
  return `Due ${days(releaseDays)} after ${TRIGGER[releaseTrigger]}.`;
}

function interestAnswer({ interestAnnualPercent }: StateRule["private"]) {
  return interestAnnualPercent === null
    ? "We didn't find a fixed rate that applies."
    : `${interestAnnualPercent}% a year, simple interest.`;
}

function deadlineAnswer({ days: d, months, trigger }: StateRule["lien"]) {
  const length = d ? days(d) : months ? `${months} month${months === 1 ? "" : "s"}` : null;
  if (!length) return "We didn't find a deadline we can state as a number. Don't assume there is none.";
  if (!trigger) return `The period is ${length}. See the note below for when it starts.`;
  return `${length} after ${DEADLINE_TRIGGER[trigger]}.`;
}

function Answer({ lead, note, citations = [] }: { lead?: string; note: string; citations?: string[] }) {
  return (
    <>
      {lead ? <p className="strong">{lead}</p> : null}
      {note ? <p>{note}</p> : null}
      {citations.length ? <p className="muted small">Citation: {citations.join("; ")}</p> : null}
    </>
  );
}

const SECTORS = [
  ["private", "Private work"],
  ["public", "Public work"],
] as const;

export default async function StatePage({ params }: Props) {
  const rule = getStateBySlug((await params).state);
  if (!rule) notFound();

  const breadcrumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Guides", item: `${SITE_URL}/guides` },
      { "@type": "ListItem", position: 2, name: rule.name, item: `${SITE_URL}/guides/${stateSlug(rule)}` },
    ],
  };
  const byTopic = [
    { heading: "How much can a GC hold?", answer: capAnswer, note: "capNote" },
    { heading: "When is a sub's retainage due?", answer: releaseAnswer, note: "releaseNote" },
    { heading: "Interest on late payment", answer: interestAnswer, note: "interestNote" },
  ] as const;

  return (
    <div className={`narrow stack ${styles.prose}`}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbs).replace(/</g, "\\u003c") }}
      />
      <nav className={styles.crumbs} aria-label="Breadcrumb">
        <Link href="/guides">Guides</Link> / {rule.name}
      </nav>
      <h1>{title(rule)}</h1>
      {rule.confidence === "low" ? (
        <p className="note stop">
          <strong>This page is incomplete and hasn&apos;t been confirmed.</strong> Don&apos;t rely on it for any date or
          amount. Ask a construction attorney.
        </p>
      ) : null}
      <p>
        These rules are for a subcontractor hired by the general contractor. As of {formatDate(rule.asOf)}.{" "}
        {CONFIDENCE[rule.confidence]} This is not legal advice.
      </p>

      {byTopic.map((topic) => (
        <section key={topic.note} className="stack">
          <h2>{topic.heading}</h2>
          {SECTORS.map(([sector, label]) => (
            <div key={sector} className="stack">
              <h3>{label}</h3>
              <Answer lead={topic.answer(rule[sector])} note={rule[sector][topic.note]} />
            </div>
          ))}
        </section>
      ))}

      <p className="muted small">
        Private work citations: {rule.private.citations.join("; ") || "none listed"}
        <br />
        Public work citations: {rule.public.citations.join("; ") || "none listed"}
      </p>

      <h2>Lien deadline on private work</h2>
      <Answer lead={deadlineAnswer(rule.lien)} note={rule.lien.note} citations={rule.lien.citations} />
      {rule.lienNotice ? (
        <>
          <h3>Notice you must give first</h3>
          <Answer note={rule.lienNotice.note} citations={rule.lienNotice.citations} />
        </>
      ) : null}
      <p className="note warn">
        A lien deadline can pass before your retainage is even due. Check it as soon as your work is finished.
      </p>

      <h2>Bond claim notice deadline on public work</h2>
      <Answer lead={deadlineAnswer(rule.bondClaim)} note={rule.bondClaim.note} citations={rule.bondClaim.citations} />

      <h2>Notices you may need to send early</h2>
      <Answer note={rule.preliminaryNotice} />

      <h2>What to check with an attorney</h2>
      {rule.openQuestions.length ? (
        <ul>
          {rule.openQuestions.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ul>
      ) : (
        <p>Ask how these rules apply to your subcontract and your job before you rely on any date.</p>
      )}

      <h2>Sources</h2>
      <ul>
        {rule.sources.map((s) => (
          <li key={s.url}>
            <a href={s.url}>{s.title}</a>
            {s.supports ? <span className="muted">: {s.supports}</span> : null}
          </li>
        ))}
      </ul>
      <p className="muted small">As of {formatDate(rule.asOf)}. Laws change.</p>

      <h2>Stop chasing retainage by hand</h2>
      <p>
        TenPercent drafts polite follow-ups to your GC and warns you about the deadlines it can work out. It doesn&apos;t
        file liens or send statutory notices.
      </p>
      <p>
        <Link href="/sign-in" className="btn">
          Start your {TRIAL_DAYS}-day trial
        </Link>
      </p>
      <p>
        Also read <Link href="/guides/how-to-collect-retainage">how to collect retainage</Link> and grab the{" "}
        <Link href="/guides/retainage-release-letter">release letter template</Link>.
      </p>
    </div>
  );
}
