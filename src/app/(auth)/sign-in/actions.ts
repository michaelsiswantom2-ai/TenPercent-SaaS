"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { auth } from "@/server/auth";
import type { FormState } from "@/ui/form";

export async function requestLink(_: FormState, data: FormData): Promise<FormState> {
  const email = z.email().safeParse(String(data.get("email")).trim().toLowerCase());
  if (!email.success) return { error: "Enter a full email address, like dana@yourcompany.com." };
  try {
    // Goes through the HTTP handler, not auth.api, because only the handler applies rate limits.
    const h = await headers();
    const origin = new URL((await auth().$context).baseURL).origin;
    const res = await auth().handler(
      new Request(`${origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          "x-forwarded-for": h.get("x-forwarded-for") ?? "",
          "user-agent": h.get("user-agent") ?? "",
        },
        body: JSON.stringify({
          email: email.data,
          name: email.data.split("@")[0],
          callbackURL: "/jobs",
          newUserCallbackURL: "/welcome",
          errorCallbackURL: "/sign-in",
        }),
      }),
    );
    if (res.status === 429) return { error: "Too many sign-in emails. Use the latest one we sent, or try again in an hour." };
    if (!res.ok) throw new Error(`Sign-in answered ${res.status}: ${await res.text()}`);
  } catch (e) {
    console.error(e);
    return { error: "We couldn't send the email. Check the address and try again." };
  }
  return { ok: `We sent a sign-in link to ${email.data}. It works for 15 minutes.` };
}
