"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { parseCsv } from "@/domain/csv";
import { todayIn } from "@/lib/dates";
import { importRows, type ImportCounts } from "@/server/import";
import { requireCompany } from "@/server/session";
import type { FormState } from "@/ui/form";

const input = z.object({ text: z.string().min(1, "Choose a file or paste your rows first.") });

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function summary(c: ImportCounts): string {
  const parts = [
    c.contractorsAdded && `added ${plural(c.contractorsAdded, "GC")}`,
    c.jobsAdded && `added ${plural(c.jobsAdded, "job")}`,
    c.invoicesAdded && `added ${plural(c.invoicesAdded, "invoice")}`,
    c.invoicesUpdated && `updated ${plural(c.invoicesUpdated, "invoice")}`,
    c.paymentsAdded && `added ${plural(c.paymentsAdded, "payment")}`,
    c.paymentsUpdated && `updated ${plural(c.paymentsUpdated, "payment")}`,
  ].filter(Boolean);
  const done = parts.length ? `Imported: ${parts.join(", ")}.` : "Nothing changed. This was already imported.";
  return c.skipped ? `${done} Left out ${plural(c.skipped, "row")} you had already entered another way.` : done;
}

export async function importCsv(_prev: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const parsedInput = input.safeParse({ text: data.get("text") });
  if (!parsedInput.success) return { error: parsedInput.error.issues[0].message };
  // Form posts turn line breaks into CRLF, which would count toward the size limit.
  const { rows, errors } = parseCsv(parsedInput.data.text.replace(/\r\n/g, "\n"), todayIn(co.timezone));
  if (!rows.length) return { error: errors[0]?.message ?? "There's nothing to import." };
  const counts = await importRows(getDb(), co, rows);
  revalidatePath("/jobs");
  revalidatePath("/contractors");
  return { ok: summary(counts) };
}
