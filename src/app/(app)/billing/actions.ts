"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { PLANS, type PlanId } from "@/domain/plans";
import { env, features } from "@/lib/env";
import { openPortal, startCheckout } from "@/server/billing";
import { requireCompany } from "@/server/session";
import type { FormState } from "@/ui/form";

const checkoutInput = z.object({ plan: z.enum(PLANS.map((p) => p.id) as [PlanId, ...PlanId[]]) });

async function goToStripe(url: () => Promise<string>): Promise<FormState> {
  if (!features().billing) return { error: `Online payment isn't switched on yet. Email ${env().SUPPORT_EMAIL}.` };
  let to: string;
  try {
    to = await url();
  } catch (e) {
    console.error("Could not reach Stripe", e);
    return { error: `We couldn't open the payment page. Try again, or email ${env().SUPPORT_EMAIL}.` };
  }
  redirect(to);
}

export async function choosePlan(_prev: FormState, data: FormData): Promise<FormState> {
  const co = await requireCompany();
  const input = checkoutInput.safeParse({ plan: data.get("plan") });
  if (!input.success) return { error: "Choose one of the plans." };
  return goToStripe(() => startCheckout(getDb(), co, input.data.plan));
}

export async function managePlan(): Promise<FormState> {
  const co = await requireCompany();
  return goToStripe(() => openPortal(getDb(), co));
}
