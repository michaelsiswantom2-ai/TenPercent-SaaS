import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { env, features } from "@/lib/env";
import { quickbooks } from "@/server/accounting/quickbooks";
import { createState } from "@/server/accounting/sync";
import { requireCompany } from "@/server/session";

export async function GET() {
  const co = await requireCompany();
  if (!features().quickbooks) redirect("/accounting");

  const { state, cookie, maxAgeSeconds } = createState(co.id);
  (await cookies()).set("qb_state", cookie, {
    httpOnly: true,
    // Lax, so it comes back on the redirect from Intuit.
    sameSite: "lax",
    secure: env().APP_URL.startsWith("https://"),
    path: "/api/quickbooks",
    maxAge: maxAgeSeconds,
  });
  redirect(quickbooks().authorizeUrl(state, `${env().APP_URL}/api/quickbooks/callback`));
}
