import type { Metadata } from "next";
import { requireCompany } from "@/server/session";
import { ImportForm } from "./import-form";

export const metadata: Metadata = { title: "Import" };

export default async function ImportPage() {
  await requireCompany();
  return (
    <div className="stack">
      <h1>Import jobs and invoices</h1>
      <p>
        Bring in a spreadsheet saved as CSV, or copy the cells and paste them. Each row is one invoice. You need columns for GC name, job name,
        state and retainage held; the rest can be empty or left out.
      </p>
      <p className="row">
        <a href="/import/template" download>Download the template</a>
        <a href="/export" download>Export your jobs</a>
      </p>
      <ImportForm />
    </div>
  );
}
