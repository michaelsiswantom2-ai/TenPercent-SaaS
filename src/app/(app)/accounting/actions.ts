"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { getStateRule } from "@/data/states";
import { isYmd, todayIn } from "@/lib/dates";
import { disconnect, ignoreJob, mapJob, MatchError, syncCompany } from "@/server/accounting/sync";
import { requireCompany } from "@/server/session";
import type { FormState } from "@/ui/form";

const id = z.string().min(1).max(100);

const newJob = z.object({
  name: z.string().trim().min(1, "Enter a name for the job.").max(200),
  state: z.string().refine((code) => getStateRule(code) !== null, "Choose the state where the job is."),
  sector: z.enum(["private", "public"], "Choose private or public."),
  completedOn: z
    .string()
    .refine((d) => d === "" || isYmd(d), "Enter a real date.")
    .transform((d) => d || null),
});

export async function syncNow(): Promise<FormState> {
  const co = await requireCompany();
  const result = await syncCompany(getDb(), co.id);
  revalidatePath("/accounting");
  return result.ok ? { ok: "Synced with QuickBooks." } : { error: result.error };
}

export async function disconnectQuickBooks(): Promise<FormState> {
  const co = await requireCompany();
  await disconnect(getDb(), co.id);
  revalidatePath("/accounting");
  return { ok: "QuickBooks is disconnected." };
}

export async function matchJob(_prev: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const form = Object.fromEntries(data);
  const picked = z.object({ externalJobId: id, projectId: z.union([id, z.literal("")]) }).safeParse(form);
  if (!picked.success) return { error: "Something went wrong. Reload the page and try again." };
  const { externalJobId, projectId } = picked.data;
  const created = projectId ? null : newJob.safeParse(form);
  if (created && !created.success) return { error: created.error.issues[0].message };

  if (created?.data.completedOn && created.data.completedOn > todayIn(co.timezone)) {
    return { error: "The day your work finished can't be in the future. Leave it empty if you're still working." };
  }

  try {
    await mapJob(getDb(), co.id, externalJobId, created ? { create: created.data } : { projectId });
  } catch (e) {
    if (e instanceof MatchError) return { error: e.message };
    throw e;
  }
  revalidatePath("/accounting");
  return { ok: "Job matched." };
}

export async function ignoreFoundJob(_prev: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const parsed = id.safeParse(data.get("externalJobId"));
  if (!parsed.success) return { error: "Something went wrong. Reload the page and try again." };
  await ignoreJob(getDb(), co.id, parsed.data);
  revalidatePath("/accounting");
  return { ok: "Ignored." };
}
