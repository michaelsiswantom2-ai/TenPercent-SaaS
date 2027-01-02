/** "$12,345.67"; whole dollars drop the cents. */
export function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

/** Parses "$1,234.50", "(200)", "-200" into cents. Returns null when it isn't money. */
export function parseMoney(input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s) || s.startsWith("-") || s.startsWith("$-");
  const digits = s.replace(/[()$,\s-]/g, "");
  if (!/^\d{1,11}(\.\d{1,2})?$|^\.\d{1,2}$/.test(digits)) return null;
  const [whole, frac = ""] = digits.split(".");
  const cents = Number(whole || 0) * 100 + Number(frac.padEnd(2, "0"));
  return negative ? -cents : cents;
}
