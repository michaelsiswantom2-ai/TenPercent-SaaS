"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { company, user } from "@/db/schema";
import { auth } from "@/server/auth";
import { companyInput } from "@/server/company";
import { requireCompany } from "@/server/session";
import type { FormState } from "@/ui/form";

export async function saveCompany(_: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const input = companyInput.safeParse(Object.fromEntries(data));
  if (!input.success) return { error: input.error.issues[0].message };
  await getDb()
    .update(company)
    .set({ ...input.data, autoSend: data.get("autoSend") === "on" })
    .where(eq(company.id, co.id));
  revalidatePath("/settings");
  return { ok: "Settings saved. Requests already drafted keep their wording." };
}

export async function signOut(): Promise<FormState> {
  await auth().api.signOut({ headers: await headers() });
  redirect("/");
}

export async function deleteAccount(): Promise<FormState> {
  const co = await requireCompany();
  if (["active", "trialing", "past_due"].includes(co.subscriptionStatus ?? "") && !co.cancelAtPeriodEnd) {
    return { error: "Cancel your plan on the Plan page first, so you aren't charged again." };
  }
  await auth().api.signOut({ headers: await headers() });
  await getDb().delete(user).where(eq(user.id, co.ownerId));
  redirect("/");
}
