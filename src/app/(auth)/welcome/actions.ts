"use server";

import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { company } from "@/db/schema";
import { TRIAL_DAYS } from "@/domain/plans";
import { companyInput } from "@/server/company";
import { getUser } from "@/server/session";
import type { FormState } from "@/ui/form";

export async function createCompany(_: FormState, data: FormData): Promise<FormState> {
  const user = await getUser();
  if (!user) redirect("/sign-in");
  const input = companyInput.safeParse(Object.fromEntries(data));
  if (!input.success) return { error: input.error.issues[0].message };
  if (data.get("agree") !== "on") return { error: "Tick the box to agree to the terms." };
  await getDb()
    .insert(company)
    .values({
      ...input.data,
      ownerId: user.id,
      replyToEmail: user.email,
      trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000),
    })
    .onConflictDoNothing();
  redirect("/jobs/new");
}
