import { describe, expect, test } from "vitest";
import { quickbooks, toCents } from "@/server/accounting/quickbooks";
import { AccountingApiError, AccountingAuthError } from "@/server/accounting/types";

process.env.QUICKBOOKS_CLIENT_ID = "client";
process.env.QUICKBOOKS_CLIENT_SECRET = "secret";

const NOW = new Date("2026-06-15T12:00:00Z");
const session = { accessToken: "at", externalCompanyId: "999" };
const json = (body: unknown, status = 200, headers?: HeadersInit) => Response.json(body, { status, headers });

function fake(answer: (url: URL, init: RequestInit) => Response) {
  const calls: URL[] = [];
  const waits: number[] = [];
  const connector = quickbooks({
    now: () => NOW,
    sleep: async (ms) => void waits.push(ms),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push(url);
      return answer(url, init!);
    },
  });
  return { connector, calls, waits };
}

test("dollars become exact cents", () => {
  expect([0.1, 0.29, 1.005, 1234.57, -19.99, 0, undefined].map(toCents)).toEqual([10, 29, 101, 123457, -1999, 0, 0]);
});

test("reads every page, names jobs from the sub-customer, and flags voids", async () => {
  const invoice = (n: number) => ({
    Id: String(n),
    CustomerRef: { value: "7" },
    TotalAmt: 900.1,
    Balance: 0.3,
    Line: [
      { Amount: 1000.1, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { ItemRef: { name: "Labor" } } },
      {
        Amount: -100,
        DetailType: "SalesItemLineDetail",
        SalesItemLineDetail: { ItemRef: { name: "Retainage" }, ItemAccountRef: { name: "Retainage Receivable" } },
      },
      { Amount: 900.1, DetailType: "SubTotalLineDetail" },
    ],
    LinkedTxn: [{ TxnId: "p1", TxnType: "Payment" }, { TxnId: "e1", TxnType: "Estimate" }],
  });
  const { connector, calls } = fake((url) => {
    const q = url.searchParams.get("query")!;
    if (q.includes("FROM Customer")) {
      return json({ QueryResponse: { Customer: [{ Id: "7", FullyQualifiedName: "Apex Builders:Mill St", ParentRef: { value: "1" } }] } });
    }
    const start = Number(/STARTPOSITION (\d+)/.exec(q)![1]);
    const count = start === 1 ? 500 : 1;
    const Invoice = Array.from({ length: count }, (_, i) => invoice(start + i));
    if (start > 1) Invoice[0] = { ...invoice(501), TotalAmt: 0, Balance: 0, Line: [], ...{ PrivateNote: "Voided" } };
    return json({ QueryResponse: { Invoice } });
  });

  const batch = await connector.fetchInvoices(session, null);
  expect(batch.complete).toBe(true);
  expect(batch.invoices).toHaveLength(501);
  expect(batch.invoices[0]).toMatchObject({
    customerName: "Apex Builders",
    jobName: "Mill St",
    totalCents: 90010,
    balanceCents: 30,
    voided: false,
    paymentIds: ["p1"],
  });
  expect(batch.invoices[0].lines).toHaveLength(2);
  expect(batch.invoices[500].voided).toBe(true);
  expect(calls[0].origin).toBe("https://sandbox-quickbooks.api.intuit.com");
  expect(calls[0].searchParams.get("minorversion")).toBe("75");
});

test("asks for changes and deletions since a recent time", async () => {
  const { connector, calls } = fake((url) =>
    url.pathname.endsWith("/cdc")
      ? json({ CDCResponse: [{ QueryResponse: [{ Invoice: [{ Id: "4", status: "Deleted" }, { Id: "5" }] }] }] })
      : json({ QueryResponse: {} }),
  );
  const batch = await connector.fetchInvoices(session, new Date("2026-06-01T00:00:00Z"));
  expect(batch.complete).toBe(false);
  expect(batch.invoices).toMatchObject([{ externalId: "4", voided: true }]);
  expect(calls[1].searchParams.get("query")).toContain("Metadata.LastUpdatedTime >= '2026-06-01T00:00:00.000Z'");
});

test("reads everything when the last sync is older than the change feed", async () => {
  const { connector, calls } = fake(() => json({ QueryResponse: {} }));
  const batch = await connector.fetchInvoices(session, new Date("2026-05-01T00:00:00Z"));
  expect(batch.complete).toBe(true);
  expect(calls.map((c) => c.pathname.split("/").pop())).toEqual(["query"]);
});

describe("retries", () => {
  test("waits as long as Intuit asks, then succeeds", async () => {
    let n = 0;
    const { connector, waits } = fake(() =>
      ++n === 1 ? json({}, 429, { "retry-after": "7" }) : n === 2 ? json({}, 503) : json({ CompanyInfo: { CompanyName: "Ridge" } }),
    );
    expect(await connector.companyName(session)).toBe("Ridge");
    expect(waits).toEqual([7000, 2000]);
  });

  test("gives up after three tries", async () => {
    const { connector, calls } = fake(() => json({}, 500));
    await expect(connector.companyName(session)).rejects.toBeInstanceOf(AccountingApiError);
    expect(calls).toHaveLength(3);
  });
});

describe("tokens", () => {
  test("keeps the rotated refresh token", async () => {
    const { connector } = fake((_, init) => {
      expect(String(init.body)).toBe("grant_type=refresh_token&refresh_token=old");
      return json({ access_token: "a2", refresh_token: "new", expires_in: 3600 });
    });
    expect(await connector.refresh("old")).toEqual({
      accessToken: "a2",
      refreshToken: "new",
      accessTokenExpiresAt: new Date("2026-06-15T13:00:00Z"),
    });
  });

  test("invalid_grant means reconnect", async () => {
    const { connector } = fake(() => json({ error: "invalid_grant" }, 400));
    await expect(connector.refresh("old")).rejects.toBeInstanceOf(AccountingAuthError);
  });
});
