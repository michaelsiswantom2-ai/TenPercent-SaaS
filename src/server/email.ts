import "server-only";
import { env } from "@/lib/env";

export interface Email {
  to: string;
  /** Display name; the address is always ours so SPF and DKIM pass. */
  fromName: string;
  replyTo?: string;
  cc?: string;
  subject: string;
  text: string;
  attachments?: { name: string; content: Uint8Array }[];
  /** Same key = same email. The provider drops repeats for 24 hours. */
  idempotencyKey?: string;
}

export type SendResult =
  | { ok: true; id: string }
  /** `retry` is true for outages and rate limits, false when the email itself was refused. */
  | { ok: false; retry: boolean; error: string };

export type Mailer = (email: Email) => Promise<SendResult>;

const headerSafe = (s: string) => s.replace(/[\r\n"<>\\]/g, " ").trim();

export const sendEmail: Mailer = async (email) => {
  const { RESEND_API_KEY, EMAIL_FROM } = env();
  const from = `"${headerSafe(email.fromName)}" <${EMAIL_FROM}>`;

  if (!RESEND_API_KEY) {
    console.info(`[email not sent: no RESEND_API_KEY]\nFrom: ${from}\nTo: ${email.to}\nSubject: ${email.subject}\n\n${email.text}\n`);
    return { ok: true, id: `log-${crypto.randomUUID()}` };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${RESEND_API_KEY}`,
        "content-type": "application/json",
        ...(email.idempotencyKey ? { "idempotency-key": email.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from,
        to: [email.to],
        cc: email.cc ? [email.cc] : undefined,
        reply_to: email.replyTo,
        subject: headerSafe(email.subject),
        text: email.text,
        attachments: email.attachments?.map((a) => ({
          filename: a.name,
          content: Buffer.from(a.content).toString("base64"),
        })),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (res.ok && data.id) return { ok: true, id: data.id };
    return {
      ok: false,
      retry: res.status === 429 || res.status >= 500 || res.status === 409,
      error: data.message ?? `Email provider answered ${res.status}`,
    };
  } catch (e) {
    return { ok: false, retry: true, error: e instanceof Error ? e.message : "Email provider unreachable" };
  }
};
