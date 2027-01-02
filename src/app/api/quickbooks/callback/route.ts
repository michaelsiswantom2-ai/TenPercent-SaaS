import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { env, features } from "@/lib/env";
import { saveConnection, syncCompany, verifyState } from "@/server/accounting/sync";
import { requireCompany } from "@/server/session";

/** The first sync runs after the redirect and can take a while. */
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const co = await requireCompany();
  if (!features().quickbooks) redirect("/accounting");

  const jar = await cookies();
  const cookie = jar.get("qb_state")?.value ?? "";
  jar.delete({ name: "qb_state", path: "/api/quickbooks" });

  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const realmId = params.get("realmId") ?? "";
  if (!verifyState(cookie, params.get("state") ?? "", co.id)) redirect("/accounting?result=expired");
  if (params.get("error") === "access_denied") redirect("/accounting?result=cancelled");
  if (!code || !/^\d{1,30}$/.test(realmId)) redirect("/accounting?result=failed");

  const db = getDb();
  try {
    await saveConnection(db, co.id, {
      code,
      externalCompanyId: realmId,
      redirectUri: `${env().APP_URL}/api/quickbooks/callback`,
    });
  } catch (e) {
    console.error(`Could not connect QuickBooks for company ${co.id}`, e);
    redirect("/accounting?result=failed");
  }
  after(() => syncCompany(db, co.id));
  redirect("/accounting?result=connected");
}
