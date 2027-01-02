import "server-only";
import type { ExternalInvoice } from "@/db/schema";
import type { NeutralInvoice, NeutralLine } from "./types";

export interface Detection {
  basis: ExternalInvoice["basis"];
  retainedCents: number;
  releasedCents: number;
}

const HELD_WORDS = /retainage|retention|holdback/i;
const NOT_MONEY = /\b(?:retaining|retainer|retention)\s+(?:walls?|ponds?|basins?|tanks?)\b/gi;
/** "Retainer" usually means a deposit. Only read it as retainage when it says money is held, or a small percentage. */
const RETAINER_AS_HELD = /withh[eo]ld|\bheld\b|(?<![\d.])(?:10|[1-9](?:\.\d+)?)\s*%/i;

const SHORT_MIN_PERCENT = 3;
const SHORT_MAX_PERCENT = 11;

function isRetainageLine(line: NeutralLine): boolean {
  const text = [line.description, line.itemName, line.accountName].join(" | ").replace(NOT_MONEY, "");
  return HELD_WORDS.test(text) || (/retainer/i.test(text) && RETAINER_AS_HELD.test(text));
}

/** What one invoice says about retainage, on its own. null = nothing. */
export function detect(invoice: NeutralInvoice): Detection | null {
  if (invoice.voided) return null;
  const { totalCents: total, balanceCents: balance } = invoice;
  const matches = invoice.lines.filter(isRetainageLine);

  if (matches.length) {
    const net = matches.reduce((sum, l) => sum + l.amountCents, 0);
    if (net < 0) return { basis: "retainage_line", retainedCents: -net, releasedCents: 0 };
    if (net === 0) return null;
    // Money pays the other work on the invoice first; only the rest is retainage received.
    const paidBeyondOtherWork = total - balance - Math.max(0, total - net);
    return { basis: "release_invoice", retainedCents: 0, releasedCents: Math.min(net, Math.max(0, paidBeyondOtherWork)) };
  }

  const partlyPaid = balance > 0 && balance < total;
  const looksHeld = balance * 100 >= total * SHORT_MIN_PERCENT && balance * 100 <= total * SHORT_MAX_PERCENT;
  return partlyPaid && looksHeld ? { basis: "short_paid", retainedCents: balance, releasedCents: 0 } : null;
}

/**
 * Like `detect`, but remembers a short payment: once we've seen the GC hold an
 * amount back, money that arrives afterwards is that retainage being released.
 */
export function classify(
  invoice: NeutralInvoice,
  previous?: Pick<ExternalInvoice, "basis" | "retainedCents">,
): Detection | null {
  const fresh = detect(invoice);
  if (invoice.voided || previous?.basis !== "short_paid") return fresh;
  if (fresh && fresh.basis !== "short_paid") return fresh;
  const held = previous.retainedCents;
  // Owing more than was held means a payment was reversed or the invoice changed.
  if (invoice.balanceCents > held) return fresh;
  return { basis: "short_paid", retainedCents: held, releasedCents: held - invoice.balanceCents };
}
