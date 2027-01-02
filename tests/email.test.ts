import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: () => ({ RESEND_API_KEY: "re_test", EMAIL_FROM: "requests@mail.test", BETTER_AUTH_SECRET: "x".repeat(32) }) }));
const { sendEmail } = await import("@/server/email");

const email = { to: "lee@apex.test", fromName: "Dana", subject: "S", text: "T", idempotencyKey: "k" };
const answer = (status: number, body: object = {}) => () => Promise.resolve(Response.json(body, { status }));
const provider = (...answers: (() => Promise<Response>)[]) => {
  const f = vi.fn(() => answers.shift()!());
  vi.stubGlobal("fetch", f);
  vi.stubGlobal("setTimeout", (fn: () => void) => void queueMicrotask(fn));
  return f;
};
afterEach(() => vi.unstubAllGlobals());

describe("what each answer from the provider means", () => {
  test("a timeout is tried once more with the same key", async () => {
    const f = provider(() => Promise.reject(new Error("timed out")), answer(200, { id: "re_1" }));
    expect(await sendEmail(email)).toEqual({ ok: true, id: "re_1" });
    expect(f).toHaveBeenCalledTimes(2);
  });
  test("two timeouts are unknown, not a failure to retry tomorrow", async () => {
    provider(() => Promise.reject(new Error("timed out")), answer(503));
    expect(await sendEmail(email)).toMatchObject({ ok: false, retry: false, unknown: true });
  });
  test("a refused repeat doesn't prove the first try failed", async () => {
    provider(() => Promise.reject(new Error("timed out")), answer(429));
    expect(await sendEmail(email)).toMatchObject({ ok: false, retry: false, unknown: true });
  });
  test("a rate limit is safe to retry, a refusal is final", async () => {
    provider(answer(429), answer(422, { message: "bad address" }));
    expect(await sendEmail(email)).toMatchObject({ ok: false, retry: true, unknown: false });
    expect(await sendEmail(email)).toMatchObject({ ok: false, retry: false, unknown: false, error: "bad address" });
  });
});
