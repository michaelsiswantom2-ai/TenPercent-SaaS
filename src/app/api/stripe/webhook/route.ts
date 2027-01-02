import type Stripe from "stripe";
import { getDb } from "@/db";
import { env, features } from "@/lib/env";
import { applyStripeEvent, stripeClient } from "@/server/billing";

export async function POST(request: Request) {
  if (!features().billing) return new Response("Billing is not set up", { status: 503 });
  const stripe = stripeClient();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(await request.text(), request.headers.get("stripe-signature") ?? "", env().STRIPE_WEBHOOK_SECRET!);
  } catch {
    return new Response("Bad signature", { status: 400 });
  }
  try {
    await applyStripeEvent(getDb(), event, stripe);
  } catch (e) {
    console.error(`Stripe event ${event.id} failed`, e);
    return new Response("Failed", { status: 500 });
  }
  return new Response("ok");
}
