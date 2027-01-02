import { beforeEach, expect, test, vi } from "vitest";
import type { Db } from "@/db";
import { user } from "@/db/schema";
import { testDb } from "./db";

let db: Db;
const sendEmail = vi.hoisted(() => vi.fn(async () => ({ ok: true, id: "1" })));
vi.mock("@/db", async (original) => ({ ...(await original<object>()), getDb: () => db }));
vi.mock("@/server/email", () => ({ sendEmail }));

beforeEach(async () => {
  db = await testDb();
  sendEmail.mockClear();
  vi.resetModules();
});

async function ask(email: string, ip: string) {
  const { auth } = await import("@/server/auth");
  const origin = new URL((await auth().$context).baseURL).origin;
  const res = await auth().handler(
    new Request(`${origin}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": ip },
      body: JSON.stringify({ email, callbackURL: "/jobs" }),
    }),
  );
  return res.status;
}

test("one IP can't use up the sign-in emails for new addresses", async () => {
  await db.insert(user).values({ id: "u1", name: "Dana", email: "dana@ridge.test" });
  for (let i = 0; i < 20; i++) expect(await ask(`new${i}@x.test`, "203.0.113.5")).toBe(200);
  expect(await ask("new20@x.test", "203.0.113.5")).toBe(429);
  expect(sendEmail).toHaveBeenCalledTimes(20);
  // Other people, and customers on the same IP, still get in.
  expect(await ask("new21@x.test", "203.0.113.9")).toBe(200);
  expect(await ask("dana@ridge.test", "203.0.113.5")).toBe(200);
});

test("one address gets at most 5 sign-in emails an hour", async () => {
  for (let i = 0; i < 5; i++) expect(await ask("lee@apex.test", `203.0.113.${i + 1}`)).toBe(200);
  expect(await ask("LEE@apex.test", "203.0.113.50")).toBe(429);
});
