import { describe, expect, test } from "vitest";
import { classify, detect } from "@/server/accounting/detect";
import type { NeutralInvoice, NeutralLine } from "@/server/accounting/types";

const line = (amountCents: number, description = "", itemName = "", accountName = ""): NeutralLine => ({
  amountCents,
  description,
  itemName,
  accountName,
});

const invoice = (over: Partial<NeutralInvoice>): NeutralInvoice => ({
  externalId: "1",
  docNumber: "1001",
  date: "2026-05-01",
  customerId: "c1",
  customerName: "Apex",
  customerEmail: null,
  jobName: null,
  totalCents: 900_00,
  balanceCents: 900_00,
  lines: [line(1000_00, "Rough-in")],
  voided: false,
  paymentIds: [],
  lastPaymentOn: null,
  ...over,
});

const held = (l: NeutralLine) => detect(invoice({ lines: [line(1000_00, "Rough-in"), l] }));

describe("retainage lines", () => {
  test.each([
    ["description", line(-100_00, "Less 10% retainage")],
    ["item", line(-100_00, "", "Retention held")],
    ["account", line(-100_00, "", "Progress", "Holdback Receivable")],
    ["misspelled as retainer with a percentage", line(-100_00, "Less 10% retainer")],
    ["retainer withheld", line(-100_00, "Retainer withheld")],
  ])("found by %s", (_, l) => {
    expect(held(l)).toEqual({ basis: "retainage_line", retainedCents: 100_00, releasedCents: 0 });
  });

  test.each([
    ["a retaining wall credit", line(-100_00, "Credit: retaining wall")],
    ["a retention pond credit", line(-100_00, "Retention pond grading credit")],
    ["a deposit applied", line(-100_00, "Less retainer received")],
    ["a half-down retainer", line(-100_00, "50% retainer applied")],
  ])("ignores %s", (_, l) => {
    expect(held(l)).toBeNull();
  });

  test("lines that cancel out hold nothing", () => {
    const lines = [line(-100_00, "Retainage"), line(100_00, "Retainage")];
    expect(detect(invoice({ lines, balanceCents: 50_00 }))).toBeNull();
  });
});

describe("release invoices", () => {
  const release = (total: number, balance: number, lines = [line(100_00, "Retainage billing")]) =>
    detect(invoice({ totalCents: total, balanceCents: balance, lines }));

  test("released is what was received on it", () => {
    expect(release(100_00, 100_00)?.releasedCents).toBe(0);
    expect(release(100_00, 40_00)?.releasedCents).toBe(60_00);
    expect(release(100_00, 0)).toEqual({ basis: "release_invoice", retainedCents: 0, releasedCents: 100_00 });
  });

  test("money covers the other work first", () => {
    const lines = [line(500_00, "Change order"), line(100_00, "Retainage billing")];
    expect(release(600_00, 100_00, lines)?.releasedCents).toBe(0);
    expect(release(600_00, 30_00, lines)?.releasedCents).toBe(70_00);
    expect(release(600_00, 0, lines)?.releasedCents).toBe(100_00);
  });

  test("never more than the retainage billed, even with tax", () => {
    expect(release(108_00, 0)?.releasedCents).toBe(100_00);
  });
});

describe("short payments", () => {
  const short = (balance: number) => detect(invoice({ totalCents: 1000_00, balanceCents: balance }));

  test.each([30_00, 100_00, 110_00])("a balance of %i cents out of 100000 counts", (balance) => {
    expect(short(balance)).toEqual({ basis: "short_paid", retainedCents: balance, releasedCents: 0 });
  });

  test.each([0, 29_99, 110_01, 1000_00])("a balance of %i cents does not", (balance) => {
    expect(short(balance)).toBeNull();
  });

  test("later money is a release of what was held", () => {
    const before = { basis: "short_paid" as const, retainedCents: 100_00 };
    const now = (balance: number) => classify(invoice({ totalCents: 1000_00, balanceCents: balance }), before);
    expect(now(0)).toEqual({ basis: "short_paid", retainedCents: 100_00, releasedCents: 100_00 });
    expect(now(40_00)).toEqual({ basis: "short_paid", retainedCents: 100_00, releasedCents: 60_00 });
    // The payment bounced: nothing has been paid.
    expect(now(1000_00)).toBeNull();
  });

  test("a voided invoice is nothing, whatever it was before", () => {
    const voided = invoice({ voided: true, totalCents: 0, balanceCents: 0, lines: [] });
    expect(classify(voided, { basis: "short_paid", retainedCents: 100_00 })).toBeNull();
  });
});
