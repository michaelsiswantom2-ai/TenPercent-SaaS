import { templateCsv } from "@/domain/csv";
import { requireCompany } from "@/server/session";

export async function GET() {
  await requireCompany();
  return new Response(templateCsv(), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="tenpercent-template.csv"',
    },
  });
}
