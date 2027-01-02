import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins/magic-link";
import { getDb } from "@/db";
import * as schema from "@/db/schema";
import { env } from "@/lib/env";
import { sendEmail } from "./email";

function create() {
  const e = env();
  return betterAuth({
    appName: "TenPercent",
    baseURL: e.APP_URL,
    secret: e.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    rateLimit: { enabled: process.env.NODE_ENV === "production", storage: "database" },
    telemetry: { enabled: false },
    plugins: [
      magicLink({
        expiresIn: 60 * 15,
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          const link = `${e.APP_URL}/sign-in/confirm${new URL(url).search}`;
          const sent = await sendEmail({
            to: email,
            fromName: "TenPercent",
            subject: "Your TenPercent sign-in link",
            text: `Open this link to sign in to TenPercent:\n\n${link}\n\nIt works once and expires in 15 minutes. If you didn't ask for it, ignore this email.`,
          });
          if (!sent.ok) throw new Error(`Sign-in email failed: ${sent.error}`);
        },
      }),
      nextCookies(),
    ],
  });
}

let cached: ReturnType<typeof create> | undefined;
export const auth = () => (cached ??= create());
