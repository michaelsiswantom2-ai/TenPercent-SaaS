import "server-only";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getDb } from "@/db";
import { company, type Company } from "@/db/schema";
import { auth } from "./auth";

export const getUser = cache(async () => {
  const s = await auth().api.getSession({ headers: await headers() });
  return s?.user ?? null;
});

export const getCompany = cache(async (): Promise<Company | null> => {
  const user = await getUser();
  if (!user) return null;
  const [row] = await getDb().select().from(company).where(eq(company.ownerId, user.id));
  return row ?? null;
});

/**
 * Call first in every signed-in page, server action and route handler.
 * Every query after it must filter by the company id it returns.
 */
export async function requireCompany(): Promise<Company> {
  if (!(await getUser())) redirect("/sign-in");
  return (await getCompany()) ?? redirect("/welcome");
}
