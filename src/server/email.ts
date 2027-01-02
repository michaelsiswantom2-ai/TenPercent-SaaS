import "server-only";
import { env } from "@/lib/env";

export interface Email {
  to: string;
  /** Display name; the address is always ours so SPF and DKIM pass. */
  fromName: string;
  replyTo?: string;
  subject: string;
  text: string;
  attachments?: { name: string; content: Uint8Array }[];
  /** Same key = same email. The provider drops repeats for 24 hours. */
  idempotencyKey?: string;
}

export type SendResult =
  | { ok: true; id: string }
  /**
   * `retry`: certainly not sent, and worth trying again later.
   * `unknown`: the provider may have sent it, so trying again could send it twice.
   */
  | { ok: false; retry: boolean; unknown?: boolean; error: string };

export type Mailer = (email: Email) => Promise<SendResult>;

const headerSafe = (s: string) => s.replace(/[\r\n"<>\\]/g, " ").trim();

export const sendEmail: Mailer = async (email) => {
  const { RESEND_API_KEY, EMAIL_FROM } = env();
  const from = `"${headerSafe(email.fromName)}" <${EMAIL_FROM}>`;

  if (!RESEND_API_KEY) {
    console.info(`[email not sent: no RESEND_API_KEY]\nFrom: ${from}\nTo: ${email.to}\nSubject: ${email.subject}\n\n${email.text}\n`);
    return { ok: true, id: `log-${crypto.randomUUID()}` };
  }

  const body = JSON.stringify({
    from,
    to: [email.to],
    reply_to: email.replyTo,
    subject: headerSafe(email.subject),
    text: email.text,
    attachments: email.attachments?.map((a) => ({
      filename: a.name,
      content: Buffer.from(a.content).toString("base64"),
    })),
  });
  const attempt = async (): Promise<SendResult> => {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${RESEND_API_KEY}`,
          "content-type": "application/json",
          ...(email.idempotencyKey ? { "idempotency-key": email.idempotencyKey } : {}),
        },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (res.ok && data.id) return { ok: true, id: data.id };
      return {
        ok: false,
        retry: res.status === 429,
        // 409 means this key was used before, so an earlier try may have gone through.
        unknown: res.ok || res.status >= 500 || res.status === 409,
        error: data.message ?? `Email provider answered ${res.status}`,
      };
    } catch (e) {
      return { ok: false, retry: false, unknown: true, error: e instanceof Error ? e.message : "Email provider unreachable" };
    }
  };

  const first = await attempt();
  // Trying again right away is safe with a key: the provider drops the repeat and answers with the original.
  if (first.ok || !first.unknown || !email.idempotencyKey) return first;
  await new Promise((r) => setTimeout(r, 1_500));
  const second = await attempt();
  // A clear "no" to the repeat says nothing about the first try.
  return second.ok ? second : { ...second, retry: false, unknown: true };
};
