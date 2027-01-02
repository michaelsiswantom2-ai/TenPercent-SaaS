"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { company, trialUsed } from "@/db/schema";
import { TRIAL_DAYS } from "@/domain/plans";
import { companyInput } from "@/server/company";
import { emailHash } from "@/server/limits";
import { getUser } from "@/server/session";
import type { FormState } from "@/ui/form";

export async function createCompany(_: FormState, data: FormData): Promise<FormState> {
  const user = await getUser();
  if (!user) redirect("/sign-in");
  const input = companyInput.safeParse(Object.fromEntries(data));
  if (!input.success) return { error: input.error.issues[0].message };
  if (data.get("agree") !== "on") return { error: "Tick the box to agree to the terms." };
  const db = getDb();
  // Deleting an account and signing up again picks up the same trial.
  const hash = emailHash(user.email);
  await db.insert(trialUsed).values({ emailHash: hash, trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000) }).onConflictDoNothing();
  const [{ trialEndsAt }] = await db.select().from(trialUsed).where(eq(trialUsed.emailHash, hash));
  await db
    .insert(company)
    .values({
      ...input.data,
      ownerId: user.id,
      replyToEmail: user.email,
      trialEndsAt,
    })
    .onConflictDoNothing();
  redirect("/jobs/new");
}
