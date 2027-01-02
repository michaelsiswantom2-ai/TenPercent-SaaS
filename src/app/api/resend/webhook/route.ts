import { getDb } from "@/db";
import { env } from "@/lib/env";
import { applyDelivery, verifySvix } from "@/server/delivery";

export async function POST(request: Request) {
  const secret = env().RESEND_WEBHOOK_SECRET;
  if (!secret) return new Response("Delivery reports are not set up", { status: 503 });
  const body = await request.text();
  const id = request.headers.get("svix-id");
  const headers = { id, timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature") };
  if (!verifySvix(headers, body, secret)) return new Response("Bad signature", { status: 400 });

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  try {
    await applyDelivery(getDb(), id!, payload);
  } catch (e) {
    console.error(`Delivery report ${id} failed`, e);
    return new Response("Failed", { status: 500 });
  }
  return new Response("ok");
}
