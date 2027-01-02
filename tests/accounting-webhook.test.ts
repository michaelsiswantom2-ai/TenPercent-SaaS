import { beforeEach, expect, test, vi } from "vitest";
import { POST } from "@/app/api/quickbooks/webhook/route";
import { hmacSha256 } from "@/lib/crypto";

const mocks = vi.hoisted(() => ({
  queued: [] as (() => Promise<void>)[],
  companiesConnectedTo: vi.fn(async () => ["co1"]),
  syncCompany: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/server", () => ({ after: (task: () => Promise<void>) => mocks.queued.push(task) }));
vi.mock("@/db", () => ({ getDb: () => "db" }));
vi.mock("@/server/accounting/sync", () => ({
  companiesConnectedTo: mocks.companiesConnectedTo,
  syncCompany: mocks.syncCompany,
}));

process.env.QUICKBOOKS_WEBHOOK_TOKEN = "verifier";

beforeEach(() => {
  mocks.queued.length = 0;
  vi.clearAllMocks();
});

const post = (body: string, signature = hmacSha256(body, "verifier").toString("base64")) =>
  POST(new Request("http://x", { method: "POST", body, headers: { "intuit-signature": signature } }));

test.each([
  ["eventNotifications", { eventNotifications: [{ realmId: "999", dataChangeEvent: { entities: [] } }] }],
  ["CloudEvents", [{ specversion: "1.0", type: "qbo.invoice.updated.v1", intuitaccountid: "999" }]],
])("a signed %s notice syncs after responding", async (_, body) => {
  const res = await post(JSON.stringify(body));
  expect(res.status).toBe(200);
  expect(mocks.syncCompany).not.toHaveBeenCalled();
  await mocks.queued[0]();
  expect(mocks.companiesConnectedTo).toHaveBeenCalledWith("db", "quickbooks", ["999"]);
  expect(mocks.syncCompany).toHaveBeenCalledWith("db", "co1");
});

test.each([
  ["a wrong signature", hmacSha256("[]", "someone-else").toString("base64")],
  ["a signature of another body", hmacSha256("[ ]", "verifier").toString("base64")],
  ["an empty signature", ""],
])("rejects %s", async (_, signature) => {
  expect((await post("[]", signature)).status).toBe(401);
  expect(mocks.queued).toHaveLength(0);
});

test("rejects a signed body it can't read", async () => {
  expect((await post("not json")).status).toBe(400);
  expect((await post('{"hello":1}')).status).toBe(400);
  expect(mocks.queued).toHaveLength(0);
});
