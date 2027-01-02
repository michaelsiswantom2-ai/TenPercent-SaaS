import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { hmacSha256, signatureMatches } from "@/lib/crypto";
import { env } from "@/lib/env";
import { companiesConnectedTo, syncCompany } from "@/server/accounting/sync";

export const maxDuration = 60;

const payload = z.union([
  // CloudEvents: one entry per change.
  z.array(z.object({ intuitaccountid: z.string() })).transform((events) => events.map((e) => e.intuitaccountid)),
  z
    .object({ eventNotifications: z.array(z.object({ realmId: z.string() })) })
    .transform((body) => body.eventNotifications.map((n) => n.realmId)),
]);

/** We only learn which books changed; the sync reads what changed. */
export async function POST(request: Request) {
  const token = env().QUICKBOOKS_WEBHOOK_TOKEN;
  const signature = request.headers.get("intuit-signature");
  const raw = await request.text();
  if (!token || !signature || !signatureMatches(hmacSha256(raw, token), signature)) {
    return new Response("Bad signature", { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return new Response("Bad payload", { status: 400 });
  }
  const parsed = payload.safeParse(json);
  if (!parsed.success) return new Response("Bad payload", { status: 400 });

  after(async () => {
    const db = getDb();
    for (const companyId of await companiesConnectedTo(db, "quickbooks", [...new Set(parsed.data)])) {
      await syncCompany(db, companyId);
    }
  });
  return new Response("ok");
}
