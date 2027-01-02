"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { chaseMessage, company } from "@/db/schema";
import { closeAccount } from "@/server/account";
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
  if (data.get("autoSend") !== "on") {
    // Nothing the setting approved should go out now that it's off.
    await getDb()
      .update(chaseMessage)
      .set({ status: "draft", autoApproved: false })
      .where(and(eq(chaseMessage.companyId, co.id), eq(chaseMessage.status, "approved"), eq(chaseMessage.autoApproved, true)));
  }
  revalidatePath("/settings");
  return { ok: "Settings saved. Requests already drafted keep their wording." };
}

export async function signOut(): Promise<FormState> {
  await auth().api.signOut({ headers: await headers() });
  redirect("/");
}

export async function deleteAccount(): Promise<FormState> {
  const co = await requireCompany();
  const error = await closeAccount(getDb(), co);
  if (error) return { error };
  await auth().api.signOut({ headers: await headers() });
  redirect("/");
}
