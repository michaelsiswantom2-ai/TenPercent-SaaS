import type { StateRule } from "@/data/state-rule";
import { addDays, daysBetween, formatDate, maxYmd, minYmd, type Ymd } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { JobTiming } from "./timing";

/** The sequence, in order. `firm` steps always need the sub's approval. */
export const CHASE_STEPS = [
  { key: "closeout", name: "Closeout packet", firm: false },
  { key: "due", name: "Release request", firm: false },
  { key: "followup", name: "Follow-up", firm: false },
  { key: "firm", name: "Overdue notice", firm: true },
  { key: "final", name: "Final request", firm: true },
] as const;

/** Shortest wait between two emails to the same GC. A skipped step doesn't count. */
export const STEP_GAP_DAYS = 7;
/** The wait when a lien or bond deadline is near, so the last request still lands before it. */
export const RUSHED_GAP_DAYS = 3;
const RUSHED_WITHIN_DAYS = 45;

/**
 * When each step should go out. Asking for money waits for the release date;
 * the firm steps move earlier if a lien or bond deadline is close, but never
 * before the money is due.
 */
export function plannedDates(completedOn: Ymd, timing: JobTiming): Ymd[] {
  const due = timing.release!.on;
  const claim = timing.claim?.on;
  const firm = claim ? maxYmd(addDays(due, 3), minYmd(addDays(due, 30), addDays(claim, -30))) : addDays(due, 30);
  const final = claim
    ? maxYmd(addDays(firm, STEP_GAP_DAYS), minYmd(addDays(due, 45), addDays(claim, -21)))
    : addDays(due, 45);
  return [completedOn, due, minYmd(addDays(due, 14), addDays(firm, -1)), firm, final];
}

/** What's already happened with a step. Cancelled messages don't count. */
export interface PastStep {
  step: number;
  /** When it was sent or skipped; null while it's still waiting. */
  resolvedOn: Ymd | null;
  skipped?: boolean;
}

export interface NextStep {
  step: number;
  on: Ymd;
}

/** The next step not yet sent or skipped, and when it's due. null = sequence finished. */
export function nextStep(planned: Ymd[], past: PastStep[], promisedOn: Ymd | null, claimOn: Ymd | null = null): NextStep | null {
  const resolved = past.filter((p) => p.resolvedOn !== null);
  const step = resolved.length ? Math.max(...resolved.map((p) => p.step)) + 1 : 0;
  if (step >= CHASE_STEPS.length) return null;
  const floor: Ymd[] = [planned[step]];
  const last = resolved.filter((p) => !p.skipped).map((p) => p.resolvedOn!).sort().at(-1);
  if (last) {
    const left = claimOn ? daysBetween(last, claimOn) : -1;
    floor.push(addDays(last, left >= 0 && left <= RUSHED_WITHIN_DAYS ? RUSHED_GAP_DAYS : STEP_GAP_DAYS));
  }
  // Give a promise two days' grace before asking again.
  if (promisedOn) floor.push(addDays(promisedOn, 2));
  return { step, on: maxYmd(...floor) };
}

/** Every remaining step with its projected date, for the timeline. */
export function projectSchedule(
  planned: Ymd[],
  past: PastStep[],
  promisedOn: Ymd | null,
  today: Ymd,
  claimOn: Ymd | null = null,
): NextStep[] {
  const out: NextStep[] = [];
  const sim = [...past];
  for (let n = nextStep(planned, sim, promisedOn, claimOn); n; n = nextStep(planned, sim, promisedOn, claimOn)) {
    const on = maxYmd(n.on, today);
    out.push({ step: n.step, on });
    sim.push({ step: n.step, resolvedOn: on });
  }
  return out;
}

export interface LetterContext {
  companyName: string;
  senderName: string;
  phone: string | null;
  gcContactName: string | null;
  projectName: string;
  jobNumber: string | null;
  outstandingCents: number;
  sector: "private" | "public";
  completedOn: Ymd;
  timing: JobTiming;
  rule: StateRule | null;
  today: Ymd;
  /** Labels of finished closeout items. */
  closeoutDone: string[];
  attachments: string[];
}

export function writeLetter(step: number, c: LetterContext): { subject: string; body: string } {
  const amount = formatMoney(c.outstandingCents);
  const job = c.jobNumber ? `${c.projectName} (job ${c.jobNumber})` : c.projectName;
  const hi = `Hi ${c.gcContactName?.trim().split(/\s+/)[0] || "there"},`;
  const sign = [c.senderName, c.companyName, c.phone].filter(Boolean).join("\n");
  const release = c.timing.release!;
  const packet = [
    c.closeoutDone.length ? `Done on our side: ${listing(c.closeoutDone)}.` : "",
    c.attachments.length ? `Attached: ${listing(c.attachments)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  // Only say what the law requires when the rule came from well-sourced research.
  const solid = c.rule !== null && c.rule.confidence === "high";
  const cite = c.rule?.[c.sector].citations[0];
  const why =
    release.basis === "contract"
      ? `Our subcontract calls for release by ${formatDate(release.on)}.`
      : release.basis === "state" && solid && cite
        ? `By our reading of ${cite}, release was due by ${formatDate(release.on)}.`
        : `Our work on this job finished on ${formatDate(c.completedOn)}.`;
  const interest =
    release.basis === "state" && solid && c.rule?.[c.sector].interestAnnualPercent
      ? " The same rules provide for interest on late payment."
      : "";

  const write = (subject: string, ...paras: string[]) => ({
    subject,
    body: [hi, ...paras.filter(Boolean), `Thank you,\n${sign}`].join("\n\n"),
  });

  switch (CHASE_STEPS[step].key) {
    case "closeout":
      return write(
        `Closeout and retainage for ${c.projectName}`,
        `Our work on ${job} finished on ${formatDate(c.completedOn)}, and our records show ${amount} held in retainage.`,
        packet,
        "What else do you need from us to release it, and when do you expect to? If someone else handles this, please point me to them.",
      );
    case "due":
      return write(
        `Retainage release for ${c.projectName}: ${amount}`,
        `I'm writing to request release of the ${amount} in retainage on ${job}. ${why}`,
        packet,
        "Could you let me know what date we can expect payment?",
      );
    case "followup":
      return write(
        `Following up: ${amount} retainage on ${c.projectName}`,
        `I haven't seen the ${amount} in retainage for ${job} come through yet. Is anything holding it up on your side?`,
        "If it's paperwork or a punch list item, tell me which one and we'll take care of it this week.",
      );
    case "firm":
      return write(
        `Overdue retainage on ${c.projectName}: ${amount}`,
        `The ${amount} in retainage on ${job} is still unpaid. ${why}${interest}`,
        `Please send payment, or a written payment date, by ${formatDate(addDays(c.today, 7))}. If you're withholding any part of it, please tell me how much and why.`,
      );
    case "final": {
      const claim = c.timing.claim;
      const rights =
        claim && claim.on >= c.today
          ? c.sector === "private"
            ? ", including our lien rights"
            : ", including a claim on the payment bond"
          : "";
      return write(
        `Final request: ${amount} retainage on ${c.projectName}`,
        `We've asked several times about the ${amount} in retainage on ${job}, and it's still unpaid. ${why}`,
        `I'd like to settle this directly with you. If we don't have payment or a firm date by ${formatDate(addDays(c.today, 7))}, we'll look at the other options open to us${rights}.`,
      );
    }
  }
}

function listing(items: string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export const DEFAULT_CLOSEOUT = [
  "Final lien waiver (conditional on payment)",
  "Punch list signed off",
  "Warranty letter",
  "As-builts and O&M manuals",
  "Final pay application",
] as const;
