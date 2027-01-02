import { describe, expect, test } from "vitest";
import type { StateRule } from "@/data/state-rule";
import { nextStep, plannedDates, projectSchedule, writeLetter } from "@/domain/chase";
import { accruedInterest, claimDates, dueAlert, jobTiming, type JobDates } from "@/domain/timing";
import { addMonths, daysBetween } from "@/lib/dates";
import { parseMoney } from "@/lib/money";

const side = {
  capPercent: 10, capNote: "", releaseDays: 10, releaseTrigger: "gc_receives_payment" as const,
  releaseNote: "", interestAnnualPercent: 18, interestNote: "", citations: ["Test Code § 1"],
};
const rule: StateRule = {
  code: "ZZ", name: "Testland", private: side, public: side,
  lien: { days: 75, months: null, trigger: "sub_last_furnishing", note: "lien note", citations: [] },
  bondClaim: { days: 90, months: null, trigger: "project_completion", note: "", citations: [] },
  preliminaryNotice: "", sources: [{ url: "https://example.com", title: "", supports: "" }],
  confidence: "high", openQuestions: [], asOf: "2027-01-02",
};
const job: JobDates = {
  sector: "private", completedOn: "2026-09-01", substantialCompletionOn: null,
  finalCompletionOn: null, gcPaidOn: null, contractReleaseOn: null,
};

describe("release date", () => {
  test("nothing before the work is finished", () => {
    expect(jobTiming({ ...job, completedOn: null }, rule)).toMatchObject({ release: null, claim: null });
  });
  test("falls back to an estimate and says which date is missing", () => {
    expect(jobTiming(job, rule)).toMatchObject({ release: { on: "2026-10-01", basis: "estimate" }, missing: "gcPaidOn" });
  });
  test("uses the state rule once its trigger date is known", () => {
    expect(jobTiming({ ...job, gcPaidOn: "2026-10-05" }, rule).release).toMatchObject({ on: "2026-10-15", basis: "state" });
  });
  test("the contract wins", () => {
    expect(jobTiming({ ...job, gcPaidOn: "2026-10-05", contractReleaseOn: "2026-12-01" }, rule).release).toMatchObject({ on: "2026-12-01", basis: "contract" });
  });
  test("no rule still gives an estimate", () => {
    expect(jobTiming(job, null).release?.basis).toBe("estimate");
  });
});

describe("claim deadline", () => {
  test("a notice due before the lien is its own, earlier deadline", () => {
    const withNotice = (days: number | null, daysBeforeLien: number | null) =>
      jobTiming(job, { ...rule, lienNotice: { days, daysBeforeLien, note: "Notice", citations: [] } });
    const t = withNotice(60, null);
    expect(t.notice).toMatchObject({ kind: "notice", on: "2026-10-31" });
    expect(claimDates(t).map((d) => d.kind)).toEqual(["notice", "lien"]);
    expect(withNotice(null, 30).notice?.on).toBe("2026-10-16");
    expect(withNotice(60, 30).notice?.on).toBe("2026-10-16");
    expect(jobTiming({ ...job, sector: "public" }, { ...rule, lienNotice: { days: 60, daysBeforeLien: null, note: "", citations: [] } }).notice).toBeNull();
    expect(dueAlert(t.notice, "2026-10-01")).toMatchObject({ key: "notice:2026-10-31:30" });
  });

  test("lien on private work counts from the sub's last day", () => {
    expect(jobTiming(job, rule).claim).toMatchObject({ kind: "lien", on: "2026-11-15", early: false });
  });
  test("bond on public work without a completion date counts early and says so", () => {
    expect(jobTiming({ ...job, sector: "public" }, rule).claim).toMatchObject({ kind: "bond", on: "2026-11-30", early: true });
  });
  test("bond uses the earlier completion date", () => {
    const t = jobTiming({ ...job, sector: "public", substantialCompletionOn: "2026-10-01", finalCompletionOn: "2026-11-01" }, rule);
    expect(t.claim).toMatchObject({ on: "2026-12-30", early: false });
  });
  test("uncomputable deadlines show the note, not a date", () => {
    const r = { ...rule, lien: { ...rule.lien, trigger: "other" as const } };
    expect(jobTiming(job, r)).toMatchObject({ claim: null, claimNote: "lien note" });
  });
  test("months clamp to month end", () => {
    expect(addMonths("2026-10-31", 4)).toBe("2027-02-28");
    expect(addMonths("2026-12-31", 2)).toBe("2027-02-28");
  });
  test("alerts pick the tightest threshold reached, once each", () => {
    const claim = jobTiming(job, rule).claim;
    expect(dueAlert(claim, "2026-09-02")).toBeNull();
    expect(dueAlert(claim, "2026-10-01")).toMatchObject({ key: "lien:2026-11-15:45", daysLeft: 45 });
    expect(dueAlert(claim, "2026-11-03")).toMatchObject({ key: "lien:2026-11-15:14", daysLeft: 12 });
    expect(dueAlert(claim, "2026-11-16")).toBeNull();
  });
});

test("interest only runs from a state deadline", () => {
  expect(accruedInterest(1_000_000, job, rule, "2027-01-01")).toBeNull();
  const paid = { ...job, gcPaidOn: "2026-09-21" }; // due 2026-10-01
  expect(accruedInterest(1_000_000, paid, rule, "2026-10-31")).toMatchObject({ cents: Math.round((1_000_000 * 0.18 * 30) / 365) });
});

describe("chase plan", () => {
  const planned = plannedDates(job.completedOn!, jobTiming(job, rule));
  test("never asks for money before it's due and stays ordered", () => {
    for (const contractReleaseOn of [null, "2026-09-05", "2026-11-10", "2027-06-01"]) {
      const t = jobTiming({ ...job, contractReleaseOn }, rule);
      const p = plannedDates(job.completedOn!, t);
      expect(p.slice(1).every((d) => d >= t.release!.on)).toBe(true);
      expect([...p].sort()).toEqual(p);
    }
  });
  test("firm steps move up ahead of a lien deadline", () => {
    // Lien deadline is Nov 15; the normal dates would be Oct 31 and Nov 15.
    expect(daysBetween(planned[4], "2026-11-15")).toBeGreaterThanOrEqual(20);
  });
  test("a promise holds the next step", () => {
    expect(nextStep(planned, [], "2026-12-10")).toEqual({ step: 0, on: "2026-12-12" });
  });
  test("starting late spaces the steps out instead of sending them together", () => {
    const s = projectSchedule(planned, [], null, "2027-03-01");
    expect(s.map((x) => x.on)).toEqual(["2027-03-01", "2027-03-08", "2027-03-15", "2027-03-22", "2027-03-29"]);
  });
  test("a near deadline shortens the gaps so the last request lands first", () => {
    const today = "2026-10-21"; // 25 days before the Nov 15 lien deadline
    const s = projectSchedule(planned, [], null, today, "2026-11-15");
    expect(s).toHaveLength(5);
    expect(daysBetween(s[4].on, "2026-11-15")).toBeGreaterThanOrEqual(10);
  });
  test("skipping a step doesn't add a wait; the sequence ends", () => {
    expect(nextStep(planned, [{ step: 0, resolvedOn: "2027-01-01", skipped: true }], null)).toEqual({ step: 1, on: planned[1] });
    expect(nextStep(planned, [{ step: 4, resolvedOn: "2027-01-01" }], null)).toBeNull();
  });
});

describe("letters", () => {
  const base = {
    companyName: "Ridge Electric", senderName: "Dana Reyes", phone: null, gcContactName: "Lee Park",
    projectName: "Mill St", jobNumber: null, outstandingCents: 1_234_567, sector: "private" as const,
    completedOn: job.completedOn!, rule, today: "2026-10-25", closeoutDone: [], attachments: [],
  };
  const withState = { ...base, timing: jobTiming({ ...job, gcPaidOn: "2026-09-21" }, rule) };
  test("cites the statute only when the rule is high confidence", () => {
    expect(writeLetter(3, withState).body).toContain("Test Code § 1");
    const shaky = { ...withState, rule: { ...rule, confidence: "medium" as const } };
    expect(writeLetter(3, shaky).body).not.toContain("Test Code");
    expect(writeLetter(3, shaky).body).not.toContain("interest");
  });
  test("mentions lien rights only while they exist", () => {
    expect(writeLetter(4, withState).body).toContain("lien rights");
    expect(writeLetter(4, { ...withState, today: "2026-12-25" }).body).not.toContain("lien");
  });
  test("has no blanks or leftovers", () => {
    for (let i = 0; i < 5; i++) {
      const l = writeLetter(i, withState);
      expect(l.body + l.subject).not.toMatch(/undefined|null|\n\n\n/);
      expect(l.body).toContain("$12,345.67");
    }
  });
});

test("money parsing", () => {
  expect(parseMoney("$1,234.50")).toBe(123450);
  expect(parseMoney("(200)")).toBe(-20000);
  expect(parseMoney("-$1.05")).toBe(-105);
  expect(parseMoney("19.99")).toBe(1999);
  expect(parseMoney("12.345")).toBeNull();
  expect(parseMoney("abc")).toBeNull();
});
