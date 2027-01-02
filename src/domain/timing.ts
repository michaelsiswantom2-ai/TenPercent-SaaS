import type { StateRule } from "@/data/state-rule";
import { addDays, addMonths, daysBetween, formatDate, minYmd, type Ymd } from "@/lib/dates";

/** The dates on a job that timing depends on. */
export interface JobDates {
  sector: "private" | "public";
  completedOn: Ymd | null;
  substantialCompletionOn: Ymd | null;
  finalCompletionOn: Ymd | null;
  gcPaidOn: Ymd | null;
  contractReleaseOn: Ymd | null;
}

/** Used only when neither the contract nor the state gives a date. Not a legal deadline. */
export const FALLBACK_RELEASE_DAYS = 30;

export interface ReleaseDate {
  on: Ymd;
  basis: "contract" | "state" | "estimate";
  explain: string;
}
export interface ClaimDeadline {
  kind: "notice" | "lien" | "bond";
  on: Ymd;
  /** True when we had to count from an earlier date than the rule does, so the real deadline may be later. */
  early: boolean;
  explain: string;
}
export interface JobTiming {
  release: ReleaseDate | null;
  claim: ClaimDeadline | null;
  /** A notice to the owner that must go out before the lien, or the lien is lost. */
  notice: ClaimDeadline | null;
  /** Shown when the claim clock exists but can't be turned into a date. */
  claimNote: string | null;
  /** A date the user could add to get a better answer. */
  missing: "gcPaidOn" | "substantialCompletionOn" | "finalCompletionOn" | null;
}

const TRIGGER = {
  sub_completion: { field: "completedOn", label: "your work finished" },
  substantial_completion: { field: "substantialCompletionOn", label: "the project was substantially complete" },
  final_completion: { field: "finalCompletionOn", label: "the project was finally complete" },
  gc_receives_payment: { field: "gcPaidOn", label: "the GC was paid" },
} as const;

export function jobTiming(job: JobDates, rule: StateRule | null): JobTiming {
  const none: JobTiming = { release: null, claim: null, notice: null, claimNote: null, missing: null };
  if (!job.completedOn) return none;
  const claim = claimDeadline(job, rule);
  return { ...none, ...releaseDate(job, rule), ...claim, notice: noticeDeadline(job, rule, claim.claim) };
}

function noticeDeadline(job: JobDates, rule: StateRule | null, lien: ClaimDeadline | null): ClaimDeadline | null {
  const n = rule?.lienNotice;
  if (!n || lien?.kind !== "lien") return null;
  const dates = [
    n.days && addDays(job.completedOn!, n.days),
    n.daysBeforeLien && addDays(lien.on, -n.daysBeforeLien),
  ].filter((d): d is Ymd => !!d);
  if (!dates.length) return null;
  return { kind: "notice", on: minYmd(...(dates as [Ymd, ...Ymd[]])), early: lien.early, explain: n.note };
}

/** What the sub must not miss, soonest first. */
export const claimDates = (t: JobTiming) => [t.notice, t.claim].filter((d): d is ClaimDeadline => !!d).sort((a, b) => (a.on < b.on ? -1 : 1));

export const CLAIM_NAMES = { notice: "Notice to the owner", lien: "Lien", bond: "Bond claim" } as const;

function releaseDate(job: JobDates, rule: StateRule | null): Pick<JobTiming, "release" | "missing"> {
  const completedOn = job.completedOn!;
  let missing: JobTiming["missing"] = null;
  let state: ReleaseDate | null = null;

  const r = rule?.[job.sector];
  if (rule && r && r.releaseDays !== null && r.releaseTrigger && r.releaseTrigger !== "other") {
    const { field, label } = TRIGGER[r.releaseTrigger];
    const from = job[field];
    if (from) {
      state = {
        on: addDays(from, r.releaseDays),
        basis: "state",
        explain: `${rule.name} rule: ${r.releaseDays} days after ${label} (${formatDate(from)}).`,
      };
    } else if (field !== "completedOn") {
      missing = field;
    }
  }

  if (job.contractReleaseOn) {
    return {
      release: { on: job.contractReleaseOn, basis: "contract", explain: "The date you entered from your subcontract." },
      missing,
    };
  }
  if (state) return { release: state, missing };
  return {
    release: {
      on: addDays(completedOn, FALLBACK_RELEASE_DAYS),
      basis: "estimate",
      explain: `Our default of ${FALLBACK_RELEASE_DAYS} days after your work finished. This is not a legal deadline. Add the release date from your subcontract to replace it.`,
    },
    missing,
  };
}

function claimDeadline(job: JobDates, rule: StateRule | null): Pick<JobTiming, "claim" | "claimNote"> {
  if (!rule) return { claim: null, claimNote: null };
  const kind = job.sector === "private" ? ("lien" as const) : ("bond" as const);
  const d = kind === "lien" ? rule.lien : rule.bondClaim;
  if ((!d.days && !d.months) || !d.trigger || d.trigger === "other") {
    return { claim: null, claimNote: d.note || null };
  }

  const completedOn = job.completedOn!;
  let from = completedOn;
  let early = false;
  let label = "your last day of work";
  if (d.trigger === "project_completion") {
    const done = [job.substantialCompletionOn, job.finalCompletionOn].filter((x): x is Ymd => !!x);
    if (done.length) {
      // The earlier of the two gives the earlier, safer deadline.
      from = minYmd(...(done as [Ymd, ...Ymd[]]));
      label = "project completion";
    } else {
      early = true;
      label = "your last day of work, because the project completion date isn't entered";
    }
  }
  const on = d.days ? addDays(from, d.days) : addMonths(from, d.months!);
  const length = d.days ? `${d.days} days` : `${d.months} month${d.months === 1 ? "" : "s"}`;
  return {
    claim: { kind, on, early, explain: `${rule.name}: ${length} counted from ${label} (${formatDate(from)}).` },
    claimNote: d.note || null,
  };
}

/**
 * Simple interest since a STATE release deadline passed. Contract and estimated
 * dates don't start statutory interest, so they return null.
 */
export function accruedInterest(
  outstandingCents: number,
  job: JobDates,
  rule: StateRule | null,
  today: Ymd,
): { annualPercent: number; cents: number; since: Ymd } | null {
  const rate = rule?.[job.sector].interestAnnualPercent;
  if (!rate || outstandingCents <= 0) return null;
  const state = jobTiming({ ...job, contractReleaseOn: null }, rule).release;
  if (!state || state.basis !== "state" || state.on >= today) return null;
  const days = daysBetween(state.on, today);
  return { annualPercent: rate, since: state.on, cents: Math.round((outstandingCents * rate * days) / 100 / 365) };
}

/** Warn the sub this many days before a claim deadline. */
export const ALERT_DAYS = [45, 30, 14, 7, 3, 1] as const;

/** The warning that is due now, if any: the tightest threshold already reached. */
export function dueAlert(claim: ClaimDeadline | null, today: Ymd): { key: string; daysLeft: number } | null {
  if (!claim) return null;
  const daysLeft = daysBetween(today, claim.on);
  if (daysLeft < 0) return null;
  const hit = [...ALERT_DAYS].reverse().find((d) => daysLeft <= d);
  return hit ? { key: `${claim.kind}:${claim.on}:${hit}`, daysLeft } : null;
}
