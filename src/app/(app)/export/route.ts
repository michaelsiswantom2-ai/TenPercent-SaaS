import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { retainageItem } from "@/db/schema";
import { toCsv } from "@/domain/csv";
import { todayIn } from "@/lib/dates";
import { listJobs } from "@/server/jobs";
import { requireCompany } from "@/server/session";

const amount = (cents: number) => (cents / 100).toFixed(2);

const HEADER = [
  "GC name",
  "GC contact name",
  "GC email",
  "Job name",
  "Job number",
  "State",
  "Type",
  "Day work finished",
  "Invoice number",
  "Invoice date",
  "Amount billed",
  "Retainage held",
  // Named so that importing this file again doesn't record the money a second time.
  "Job retainage received to date",
  "Job retainage outstanding",
  "Job status",
];

export async function GET() {
  const co = await requireCompany();
  const db = getDb();
  const [jobs, items] = await Promise.all([
    listJobs(db, co.id),
    db
      .select()
      .from(retainageItem)
      .where(eq(retainageItem.companyId, co.id))
      .orderBy(asc(retainageItem.invoicedOn), asc(retainageItem.createdAt)),
  ]);

  const rows = jobs.flatMap((j) => {
    const own = items.filter((i) => i.projectId === j.job.id);
    return (own.length ? own : [null]).map((item, n) => [
      j.gc.name,
      j.to.name ?? "",
      j.to.email ?? "",
      j.job.name,
      j.job.jobNumber ?? "",
      j.job.state,
      j.job.sector,
      j.job.completedOn ?? "",
      item?.invoiceNumber ?? "",
      item?.invoicedOn ?? "",
      item ? amount(item.billedCents) : "",
      item ? amount(item.retainedCents) : "0.00",
      // Job totals go on the first line only, so the columns add up.
      n === 0 ? amount(j.releasedCents) : "",
      n === 0 ? amount(j.outstandingCents) : "",
      j.status,
    ]);
  });

  return new Response(toCsv([HEADER, ...rows]), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="tenpercent-${todayIn(co.timezone)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
