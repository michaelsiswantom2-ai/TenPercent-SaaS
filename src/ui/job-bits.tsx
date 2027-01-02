import type { JobRow } from "@/server/jobs";
import { formatMoney } from "@/lib/money";

/** Each step's paper color, like the copies of a carbon form. */
export const STEP_COPY = ["white", "white", "canary", "pink", "goldenrod"] as const;

export function StepTag({ step, children }: { step: number; children: React.ReactNode }) {
  return <span className={`tag copy-${STEP_COPY[step]}`}>{children}</span>;
}

/** Solid = paid or released, hatched = still held. */
export function HeldBar({ row }: { row: Pick<JobRow, "retainedCents" | "outstandingCents" | "releasedCents"> }) {
  const paid = row.retainedCents ? Math.min(100, (row.releasedCents / row.retainedCents) * 100) : 0;
  return (
    <div
      className="tenth"
      role="img"
      aria-label={`${formatMoney(row.releasedCents)} of ${formatMoney(row.retainedCents)} received, ${formatMoney(row.outstandingCents)} still held`}
    >
      <i style={{ width: `${paid}%` }} />
      {row.outstandingCents > 0 && <b />}
    </div>
  );
}
