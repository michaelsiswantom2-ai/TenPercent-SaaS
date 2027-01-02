/** Calendar dates are "YYYY-MM-DD" strings everywhere. Nothing here touches the local timezone. */
export type Ymd = string;

const DAY = 86_400_000;
const toUtc = (d: Ymd) => Date.parse(`${d}T00:00:00Z`);
const fromUtc = (ms: number): Ymd => new Date(ms).toISOString().slice(0, 10);

export function isYmd(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(toUtc(v)) && fromUtc(toUtc(v)) === v;
}
export const addDays = (d: Ymd, n: number): Ymd => fromUtc(toUtc(d) + n * DAY);
/** Clamps to month end: Jan 31 + 1 month = Feb 28. Clamping is the earlier, safer reading of a deadline. */
export function addMonths(d: Ymd, n: number): Ymd {
  const [y, m, day] = d.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(y, m - 1 + n, Math.min(day, last)));
}
/** b - a in days. */
export const daysBetween = (a: Ymd, b: Ymd): number => Math.round((toUtc(b) - toUtc(a)) / DAY);
export const maxYmd = (...d: Ymd[]): Ymd => d.reduce((a, b) => (a > b ? a : b));
export const minYmd = (...d: Ymd[]): Ymd => d.reduce((a, b) => (a < b ? a : b));

/** Today's date where the company is. */
export function todayIn(timezone: string, now: Date = new Date()): Ymd {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function formatDate(d: Ymd | null | undefined): string {
  if (!d) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(toUtc(d));
}
