import { z } from "zod";

/**
 * One state's retainage rules, from the point of view of a subcontractor
 * (someone who contracted with the general contractor, not with the owner).
 *
 * Numbers drive reminders, so the rule is: `null` unless a source states it.
 * Anything conditional or arguable goes in the matching `note`.
 */
const retainage = z.object({
  /** Highest percentage that may be withheld from the SUB. null = no statutory cap found. */
  capPercent: z.number().min(0).max(100).nullable(),
  capNote: z.string(),
  /** Days after `releaseTrigger` by which the sub's retainage is due. null = no fixed statutory period. */
  releaseDays: z.number().int().min(0).nullable(),
  releaseTrigger: z
    .enum([
      "sub_completion", // the sub's own work is finished/accepted
      "substantial_completion", // the whole project is substantially complete
      "final_completion", // the whole project is finally complete/accepted
      "gc_receives_payment", // the GC is paid the retainage by the owner
      "other",
    ])
    .nullable(),
  releaseNote: z.string(),
  /** Simple annual rate on late payment. 1.5% a month is 18. null = none found or not a fixed rate. */
  interestAnnualPercent: z.number().min(0).max(100).nullable(),
  interestNote: z.string(),
  /** Statute citations, e.g. "Cal. Civ. Code § 8812". */
  citations: z.array(z.string()),
});

/** A claim deadline counted from a trigger. Exactly one of days/months is set, or neither when not computable. */
const deadline = z.object({
  days: z.number().int().positive().nullable(),
  months: z.number().int().positive().nullable(),
  trigger: z
    .enum(["sub_last_furnishing", "project_completion", "other"])
    .nullable(),
  note: z.string(),
  citations: z.array(z.string()),
});

export const stateRuleSchema = z.object({
  code: z.string().length(2),
  name: z.string(),
  private: retainage,
  public: retainage,
  /** Deadline to RECORD/FILE a mechanics lien as a subcontractor on private commercial work. */
  lien: deadline,
  /**
   * A written notice a sub must give AFTER finishing and before the lien, or lose the lien.
   * Leave out when none was found. Notices due early in the job belong in `preliminaryNotice`.
   */
  lienNotice: z
    .object({
      /** Days after the sub's last work. */
      days: z.number().int().positive().nullable(),
      /** Days before filing the lien. Counted back from the lien deadline. */
      daysBeforeLien: z.number().int().positive().nullable(),
      note: z.string(),
      citations: z.array(z.string()),
    })
    .optional(),
  /** Deadline to give NOTICE of a payment-bond claim on state/local public work. */
  bondClaim: deadline,
  /** Early notices a sub must already have sent to have lien or bond rights. */
  preliminaryNotice: z.string(),
  /** Only pages someone read. Empty = nobody has looked this state up yet, so it gets no public guide. */
  sources: z.array(z.object({ url: z.url(), title: z.string(), supports: z.string() })),
  /** high = statute text read; medium = consistent secondary sources; low = thin or conflicting. */
  confidence: z.enum(["high", "medium", "low"]),
  /** What a construction attorney should check first. */
  openQuestions: z.array(z.string()),
  asOf: z.iso.date(),
})
  .refine((r) => r.sources.length > 0 || r.confidence === "low", "A rule without sources must be low confidence");

export type StateRule = z.infer<typeof stateRuleSchema>;
