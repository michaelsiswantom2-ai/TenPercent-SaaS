import { z } from "zod";

const optional = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Public origin, no trailing slash. */
  APP_URL: z.url().transform((u) => u.replace(/\/$/, "")),
  BETTER_AUTH_SECRET: z.string().min(32),
  /** 32 bytes, base64. Encrypts accounting tokens. */
  ENCRYPTION_KEY: z.string().refine((k) => Buffer.from(k, "base64").length === 32, {
    message: "must be 32 bytes, base64 encoded (openssl rand -base64 32)",
  }),

  /** Without these, emails are printed to the server log instead of sent. */
  RESEND_API_KEY: optional,
  RESEND_WEBHOOK_SECRET: optional,
  /** Address on a domain verified in Resend, e.g. requests@mail.example.com */
  EMAIL_FROM: z.string().default("requests@localhost.test"),
  SUPPORT_EMAIL: z.string().default("support@localhost.test"),

  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_STARTER: optional,
  STRIPE_PRICE_CREW: optional,
  STRIPE_PRICE_COMPANY: optional,

  QUICKBOOKS_CLIENT_ID: optional,
  QUICKBOOKS_CLIENT_SECRET: optional,
  QUICKBOOKS_WEBHOOK_TOKEN: optional,
  QUICKBOOKS_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
});

export type Env = z.infer<typeof schema>;
let cached: Env | undefined;

/** Read on first use, not at import, so `next build` works without secrets. */
export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(
        `Environment not configured: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
      );
    }
    if (process.env.VERCEL_ENV === "production" && !parsed.data.RESEND_API_KEY) {
      throw new Error("RESEND_API_KEY is required in production");
    }
    cached = parsed.data;
  }
  return cached;
}

/** Which optional services are set up. The UI hides what isn't. */
export const features = () => ({
  email: Boolean(env().RESEND_API_KEY),
  billing: Boolean(env().STRIPE_SECRET_KEY && env().STRIPE_WEBHOOK_SECRET),
  quickbooks: Boolean(env().QUICKBOOKS_CLIENT_ID && env().QUICKBOOKS_CLIENT_SECRET),
});
