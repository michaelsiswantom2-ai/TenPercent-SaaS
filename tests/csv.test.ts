import { describe, expect, test } from "vitest";
import { MAX_BYTES, MAX_ROWS, parseCsv, safeCell, templateCsv } from "@/domain/csv";

const head = "GC,Job,State,Retainage held";

describe("parseCsv", () => {
  test("reads aliases, full state names, date formats and money formats", () => {
    const { rows, errors, ignored } = parseCsv(
      "\uFEFFCustomer,Project,Job State,Retention,Invoice #,Invoice Date,Completion Date,Invoice Amount,Retention Received,Notes\n" +
        'Apex,Clinic,ohio,"$1,234.50",7,3/5/26,2026-04-01,"$12,345",(0),hi\n',
    );
    expect(errors).toEqual([]);
    expect(ignored).toEqual(["Notes"]);
    expect(rows[0]).toMatchObject({
      row: 2,
      gcName: "Apex",
      jobName: "Clinic",
      state: "OH",
      retainedCents: 123450,
      invoiceNumber: "7",
      invoicedOn: "2026-03-05",
      completedOn: "2026-04-01",
      billedCents: 1_234_500,
      receivedCents: 0,
      sector: null,
    });
  });

  test("reads the template and pasted tab-separated cells", () => {
    const t = parseCsv(templateCsv());
    expect(t.errors).toEqual([]);
    expect(t.rows.map((r) => [r.state, r.sector, r.receivedCents])).toEqual([["OH", "private", null], ["TX", "public", 0]]);
    expect(parseCsv("GC\tJob\tState\tRetainage held\nApex\tClinic\tTX\t50").rows[0].retainedCents).toBe(5000);
  });

  test("reports bad rows by number and keeps the good ones", () => {
    const { rows, errors } = parseCsv(
      `${head},Invoice date\nApex,A,OH,(200),\n\n,B,Narnia,abc,2/30/2026\nApex,C,OH,,\nApex,D,OH,10,\n`,
    );
    expect(rows.map((r) => [r.row, r.jobName])).toEqual([[6, "D"]]);
    expect(errors.map((e) => e.row)).toEqual([2, 4, 5]);
    expect(errors[0].message).toBe("Retainage held can't be negative.");
    expect(errors[1].message).toContain("GC name is missing");
    expect(errors[1].message).toContain('"Narnia" isn\'t a US state');
    expect(errors[1].message).toContain('"abc" isn\'t an amount');
    expect(errors[1].message).toContain("isn't a date");
    expect(errors[2].message).toBe("The retainage held is missing.");
  });

  test("refuses the same invoice twice and a job in two states", () => {
    const { rows, errors } = parseCsv(`${head},Invoice\nApex,A,OH,1,9\napex,a,OH,2,9\nApex,A,TX,3,10\n`);
    expect(rows).toHaveLength(1);
    expect(errors.map((e) => e.row)).toEqual([3, 4]);
  });

  test("names missing columns", () => {
    expect(parseCsv("GC,Job\nA,B").errors[0].message).toContain("State, Retainage held");
    expect(parseCsv("").rows).toEqual([]);
    expect(parseCsv(head).errors[0].message).toContain("no rows");
  });

  test("enforces the row and size caps at the boundary", () => {
    const line = "Apex,A,OH,1\n";
    expect(parseCsv(`${head}\n${line.repeat(MAX_ROWS)}`).rows).toHaveLength(MAX_ROWS);
    expect(parseCsv(`${head}\n${line.repeat(MAX_ROWS + 1)}`).rows).toEqual([]);
    expect(parseCsv("x".repeat(MAX_BYTES + 1)).errors[0].message).toContain("1 MB");
  });
});

test("safeCell defuses formulas but not negative numbers", () => {
  for (const bad of ["=1+1", "+1", "-1+2", "@x", "\tx", "\rx", "-cmd"]) expect(safeCell(bad)).toBe(`'${bad}`);
  for (const ok of ["-200", "-200.50", "12", "Apex", ""]) expect(safeCell(ok)).toBe(ok);
});

test("a finish date in the future is refused, since the lien clock runs from it", () => {
  const csv = "GC,Job,State,Retainage held,Finished\nApex,Clinic,TX,50,9/1/2027\n";
  expect(parseCsv(csv, "2026-10-01")).toMatchObject({ rows: [], errors: [{ row: 2 }] });
  expect(parseCsv(csv, "2027-10-01").rows).toHaveLength(1);
});
