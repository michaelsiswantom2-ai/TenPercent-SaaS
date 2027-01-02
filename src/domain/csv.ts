import Papa from "papaparse";
import type { Sector } from "@/db/schema";
import { isYmd, todayIn, type Ymd } from "@/lib/dates";
import { parseMoney } from "@/lib/money";

export const MAX_ROWS = 2000;
export const MAX_BYTES = 1_000_000;
const MAX_TEXT = 200;

/** One good line of the file. null means the cell was blank. */
export interface ImportRow {
  /** Row number as a spreadsheet shows it (the header is row 1). */
  row: number;
  gcName: string;
  contactName: string | null;
  contactEmail: string | null;
  jobName: string;
  jobNumber: string | null;
  state: string;
  sector: Sector | null;
  completedOn: Ymd | null;
  invoiceNumber: string | null;
  invoicedOn: Ymd | null;
  billedCents: number | null;
  retainedCents: number;
  receivedCents: number | null;
}

export interface RowError {
  row: number;
  message: string;
}

export interface ParsedCsv {
  rows: ImportRow[];
  errors: RowError[];
  /** Headers we didn't recognize, so their columns were left out. */
  ignored: string[];
}

const COLUMNS = {
  gcName: ["GC name", "GC", "general contractor", "contractor", "contractor name", "customer", "customer name", "client"],
  contactName: ["GC contact name", "GC contact", "contact name", "contact", "project manager"],
  contactEmail: ["GC email", "GC contact email", "contact email", "email", "email address", "customer email"],
  jobName: ["Job name", "job", "project", "project name"],
  jobNumber: ["Job number", "job #", "job no", "project number", "project #", "project no"],
  state: ["State", "job state", "project state", "ST"],
  sector: ["Type", "job type", "project type", "sector", "private or public"],
  completedOn: ["Day work finished", "work finished", "date work finished", "finished", "completed on", "completion date", "date completed", "last day of work"],
  invoiceNumber: ["Invoice number", "invoice", "invoice #", "invoice no", "pay app", "pay app number", "application number"],
  invoicedOn: ["Invoice date", "invoiced on", "date"],
  billedCents: ["Amount billed", "billed", "invoice amount", "amount", "gross amount"],
  retainedCents: ["Retainage held", "retainage", "retention", "retention held", "retainage amount", "retention amount", "retained", "retainage withheld"],
  receivedCents: ["Retainage received", "retention received", "retainage paid", "retention paid", "retainage released", "retention released", "received"],
} as const;

type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = ["gcName", "jobName", "state", "retainedCents"];

const headerKey = (h: string) => h.toLowerCase().replace(/#/g, "number").replace(/[^a-z0-9]/g, "");
const BY_HEADER = new Map<string, Column>(
  (Object.keys(COLUMNS) as Column[]).flatMap((c) => COLUMNS[c].map((alias) => [headerKey(alias), c] as const)),
);

const STATES: Record<string, string> = Object.fromEntries(
  (
    "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|" +
    "FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|" +
    "MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|" +
    "NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|" +
    "OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|" +
    "VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming"
  )
    .split("|")
    .flatMap((s) => {
      const code = s.slice(0, 2);
      return [
        [code.toLowerCase(), code],
        [s.slice(3).toLowerCase(), code],
      ];
    }),
);

function parseDate(v: string): Ymd | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v);
  const parts = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3].length === 2 ? `20${us[3]}` : us[3], us[1], us[2]] : null;
  if (!parts) return null;
  const ymd = `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
  return isYmd(ymd) ? ymd : null;
}

const fail = (message: string): ParsedCsv => ({ rows: [], errors: [{ row: 1, message }], ignored: [] });

export function parseCsv(input: string, today: Ymd = todayIn("America/New_York")): ParsedCsv {
  if (new TextEncoder().encode(input).length > MAX_BYTES) return fail("This file is over 1 MB. Split it into smaller files.");
  const { data } = Papa.parse<string[]>(input.replace(/^\uFEFF/, ""), { delimitersToGuess: [",", "\t", ";", "|"] });
  const [header = [], ...body] = data;

  const at = new Map<Column, number>();
  const ignored: string[] = [];
  header.forEach((h, i) => {
    const column = BY_HEADER.get(headerKey(h));
    if (column && !at.has(column)) at.set(column, i);
    else if (h.trim()) ignored.push(h.trim());
  });
  if (!header.some((h) => h.trim())) return fail("There's nothing to import. The first row must be column names.");
  const missing = REQUIRED.filter((c) => !at.has(c));
  if (missing.length) {
    return fail(`Missing ${missing.length === 1 ? "a column" : "columns"}: ${missing.map((c) => COLUMNS[c][0]).join(", ")}. The first row must be column names.`);
  }

  const lines = body.map((cells, i) => ({ cells, row: i + 2 })).filter((l) => l.cells.some((c) => c.trim()));
  if (!lines.length) return fail("There are column names but no rows under them.");
  if (lines.length > MAX_ROWS) return fail(`This file has ${lines.length} rows. The most we can take at once is ${MAX_ROWS}.`);

  const rows: ImportRow[] = [];
  const errors: RowError[] = [];
  const jobs = new Map<string, { state: string; row: number }>();
  const invoices = new Map<string, number>();

  for (const { cells, row } of lines) {
    const problems: string[] = [];
    // Our export puts a quote in front of cells a spreadsheet would run as a formula; take it off again.
    const get = (c: Column) => (cells[at.get(c) ?? -1] ?? "").trim().replace(/^'(?=[=+\-@])/, "");
    const text = (c: Column) => {
      const v = get(c);
      if (v.length > MAX_TEXT) problems.push(`${COLUMNS[c][0]} is longer than ${MAX_TEXT} characters.`);
      return v || null;
    };
    const money = (c: Column) => {
      const v = get(c);
      if (!v || /^\$?\s*-$/.test(v)) return null;
      const parsed = parseMoney(v);
      const cents = parsed === 0 ? 0 : parsed; // "(0)" would otherwise show as -$0.
      if (cents === null) problems.push(`${COLUMNS[c][0]} "${v}" isn't an amount.`);
      else if (cents < 0) problems.push(`${COLUMNS[c][0]} can't be negative.`);
      return cents;
    };
    const day = (c: Column) => {
      const v = get(c);
      if (!v) return null;
      const d = parseDate(v);
      if (!d) problems.push(`${COLUMNS[c][0]} "${v}" isn't a date. Use month/day/year, like 3/15/2026.`);
      return d;
    };

    const gcName = text("gcName");
    const jobName = text("jobName");
    if (!gcName) problems.push("The GC name is missing.");
    if (!jobName) problems.push("The job name is missing.");

    const rawState = get("state");
    const state = STATES[rawState.toLowerCase()];
    if (!rawState) problems.push("The state is missing.");
    else if (!state) problems.push(`"${rawState}" isn't a US state.`);

    const rawType = get("sector").toLowerCase();
    const sector: Sector | null = rawType === "private" || rawType === "public" ? rawType : null;
    if (rawType && !sector) problems.push(`Type "${rawType}" should be private or public.`);

    const contactEmail = text("contactEmail");
    if (contactEmail && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(contactEmail)) {
      problems.push(`"${contactEmail}" isn't an email address.`);
    }

    const retained = money("retainedCents");
    if (retained === null && !problems.some((p) => p.startsWith("Retainage held"))) problems.push("The retainage held is missing.");

    const parsed = {
      contactName: text("contactName"),
      jobNumber: text("jobNumber"),
      invoiceNumber: text("invoiceNumber"),
      completedOn: day("completedOn"),
      invoicedOn: day("invoicedOn"),
      billedCents: money("billedCents"),
      receivedCents: money("receivedCents"),
    };

    // A wrong year here would show the lien deadline a year late.
    if (parsed.completedOn && parsed.completedOn > today) problems.push("The day your work finished can't be in the future. Leave it empty if you're still working.");

    if (!problems.length) {
      const job = JSON.stringify([gcName!.toLowerCase(), jobName!.toLowerCase()]);
      const first = jobs.get(job);
      const invoice = parsed.invoiceNumber && JSON.stringify([job, parsed.invoiceNumber.toLowerCase()]);
      if (first && first.state !== state) {
        problems.push(`This job is in ${state} here but ${first.state} on row ${first.row}.`);
      } else if (invoice && invoices.has(invoice)) {
        problems.push(`Invoice ${parsed.invoiceNumber} for this job is already on row ${invoices.get(invoice)}. Combine them into one row.`);
      } else {
        if (!first) jobs.set(job, { state, row });
        if (invoice) invoices.set(invoice, row);
        rows.push({ row, gcName: gcName!, jobName: jobName!, state, sector, contactEmail, retainedCents: retained!, ...parsed });
      }
    }
    if (problems.length) errors.push({ row, message: problems.join(" ") });
  }
  return { rows, errors, ignored };
}

/** Stops a spreadsheet from running a cell as a formula. Plain negative numbers are left alone. */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) && !/^-\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
}

export function toCsv(rows: string[][]): string {
  return Papa.unparse(rows.map((r) => r.map(safeCell))) + "\r\n";
}

const TEMPLATE_COLUMNS: Column[] = Object.keys(COLUMNS) as Column[];

export function templateCsv(): string {
  return toCsv([
    TEMPLATE_COLUMNS.map((c) => COLUMNS[c][0]),
    ["Example Builders", "Pat Jones", "pat@example.com", "Main Street Clinic", "24-017", "OH", "private", "9/15/2026", "1001", "8/31/2026", "25000.00", "2500.00", ""],
    ["Example Builders", "Pat Jones", "pat@example.com", "County Library", "24-022", "Texas", "public", "", "1002", "9/30/2026", "18400.00", "920.00", "0"],
  ]);
}
