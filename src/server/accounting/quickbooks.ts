import "server-only";
import type { Ymd } from "@/lib/dates";
import { env } from "@/lib/env";
import {
  AccountingApiError,
  AccountingAuthError,
  type AccountingConnector,
  type AccountingSession,
  type NeutralInvoice,
  type NeutralLine,
  type TokenSet,
} from "./types";

const AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const API_BASE = {
  sandbox: "https://sandbox-quickbooks.api.intuit.com",
  production: "https://quickbooks.api.intuit.com",
};
const MINOR_VERSION = "75";
const PAGE_SIZE = 500;
const ID_CHUNK = 100;
const MAX_TRIES = 3;
const TIMEOUT_MS = 20_000;
const MAX_WAIT_MS = 30_000;
/** The change feed only reaches back 30 days; stay a day inside it. */
const CDC_LIMIT_MS = 29 * 86_400_000;
/** The change feed returns at most this many records, silently. */
const CDC_MAX_RECORDS = 1000;

interface Ref {
  value?: string;
  name?: string;
}

interface QbLine {
  Amount?: number;
  Description?: string;
  DetailType?: string;
  SalesItemLineDetail?: { ItemRef?: Ref; ItemAccountRef?: Ref };
  DiscountLineDetail?: { DiscountAccountRef?: Ref };
  GroupLineDetail?: { Line?: QbLine[] };
}

interface QbInvoice {
  Id: string;
  DocNumber?: string;
  TxnDate?: string;
  CustomerRef?: Ref;
  BillEmail?: { Address?: string };
  TotalAmt?: number;
  Balance?: number;
  PrivateNote?: string;
  Line?: QbLine[];
  LinkedTxn?: { TxnId: string; TxnType: string }[];
}

interface QbCustomer {
  Id: string;
  DisplayName?: string;
  FullyQualifiedName?: string;
  ParentRef?: Ref;
  PrimaryEmailAddr?: { Address?: string };
}

interface QbDeleted {
  Id: string;
  status?: string;
}

/** Decimal dollars to integer cents. The toFixed step removes float noise before rounding. */
export function toCents(amount: number | undefined): number {
  const n = amount ?? 0;
  return Math.sign(n) * Math.round(Number((Math.abs(n) * 100).toFixed(4)));
}

function toLines(lines: QbLine[]): NeutralLine[] {
  return lines.flatMap((l): NeutralLine[] => {
    if (l.DetailType === "SubTotalLineDetail") return [];
    if (l.GroupLineDetail) return toLines(l.GroupLineDetail.Line ?? []);
    const discount = l.DetailType === "DiscountLineDetail";
    return [
      {
        // QuickBooks reports discounts as positive amounts that come off the total.
        amountCents: discount ? -toCents(l.Amount) : toCents(l.Amount),
        description: l.Description ?? "",
        itemName: l.SalesItemLineDetail?.ItemRef?.name ?? "",
        accountName:
          l.SalesItemLineDetail?.ItemAccountRef?.name ?? l.DiscountLineDetail?.DiscountAccountRef?.name ?? "",
      },
    ];
  });
}

function toInvoice(raw: QbInvoice, customer: QbCustomer | undefined): NeutralInvoice {
  const fullName = customer?.FullyQualifiedName ?? raw.CustomerRef?.name ?? customer?.DisplayName ?? "Unknown customer";
  const [parent, ...rest] = fullName.split(":");
  const isJob = rest.length > 0;
  return {
    externalId: raw.Id,
    docNumber: raw.DocNumber ?? null,
    date: raw.TxnDate ?? null,
    customerId: raw.CustomerRef?.value ?? "",
    customerName: parent.trim(),
    customerEmail: raw.BillEmail?.Address ?? customer?.PrimaryEmailAddr?.Address ?? null,
    jobName: isJob ? rest.join(":").trim() : null,
    totalCents: toCents(raw.TotalAmt),
    balanceCents: toCents(raw.Balance),
    lines: toLines(raw.Line ?? []),
    voided: toCents(raw.TotalAmt) === 0 && /^voided/i.test(raw.PrivateNote ?? ""),
    paymentIds: (raw.LinkedTxn ?? []).filter((t) => t.TxnType === "Payment").map((t) => t.TxnId),
    lastPaymentOn: null,
  };
}

const deletedInvoice = (id: string): NeutralInvoice => ({
  externalId: id,
  docNumber: null,
  date: null,
  customerId: "",
  customerName: "",
  customerEmail: null,
  jobName: null,
  totalCents: 0,
  balanceCents: 0,
  lines: [],
  voided: true,
  paymentIds: [],
  lastPaymentOn: null,
});

const quoted = (ids: string[]) => ids.map((id) => `'${id.replace(/['\\]/g, "\\$&")}'`).join(",");

const chunks = <T>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export interface QuickBooksDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export function quickbooks(deps: QuickBooksDeps = {}): AccountingConnector {
  const http = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = deps.now ?? (() => new Date());

  /** Retries rate limits and server errors, waiting as long as Intuit asks. */
  async function send(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const res = await http(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
      if ((res.status !== 429 && res.status < 500) || attempt === MAX_TRIES) return res;
      const asked = Number(res.headers.get("retry-after"));
      await sleep(Math.min(asked > 0 ? asked * 1000 : 1000 * 2 ** (attempt - 1), MAX_WAIT_MS));
    }
  }

  const basicAuth = () =>
    `Basic ${Buffer.from(`${env().QUICKBOOKS_CLIENT_ID}:${env().QUICKBOOKS_CLIENT_SECRET}`).toString("base64")}`;

  async function token(form: Record<string, string>): Promise<TokenSet> {
    const res = await send(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: basicAuth(),
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (body.error === "invalid_grant") throw new AccountingAuthError("invalid_grant");
    if (!res.ok || !body.access_token || !body.refresh_token) {
      throw new AccountingApiError(`QuickBooks sign-in failed (${body.error ?? res.status})`, res.status);
    }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      accessTokenExpiresAt: new Date(now().getTime() + (body.expires_in ?? 3600) * 1000),
    };
  }

  async function get<T>(session: AccountingSession, path: string, params: Record<string, string> = {}): Promise<T> {
    const query = new URLSearchParams({ ...params, minorversion: MINOR_VERSION });
    const res = await send(
      `${API_BASE[env().QUICKBOOKS_ENV]}/v3/company/${encodeURIComponent(session.externalCompanyId)}/${path}?${query}`,
      { headers: { Authorization: `Bearer ${session.accessToken}`, Accept: "application/json" } },
    );
    if (!res.ok) throw new AccountingApiError(`QuickBooks request failed (${res.status})`, res.status);
    return (await res.json()) as T;
  }

  async function queryAll<T>(session: AccountingSession, entity: string, where = ""): Promise<T[]> {
    const rows: T[] = [];
    for (;;) {
      const statement = `SELECT * FROM ${entity}${where && ` WHERE ${where}`} ORDERBY Id STARTPOSITION ${rows.length + 1} MAXRESULTS ${PAGE_SIZE}`;
      const body = await get<{ QueryResponse?: Record<string, unknown> }>(session, "query", { query: statement });
      const page = (body.QueryResponse?.[entity] ?? []) as T[];
      rows.push(...page);
      if (page.length < PAGE_SIZE) return rows;
    }
  }

  async function deletedSince(session: AccountingSession, since: Date): Promise<string[] | null> {
    const body = await get<{ CDCResponse?: { QueryResponse?: { Invoice?: QbDeleted[] }[] }[] }>(session, "cdc", {
      entities: "Invoice",
      changedSince: since.toISOString(),
    });
    const changed = (body.CDCResponse ?? []).flatMap((c) => c.QueryResponse ?? []).flatMap((q) => q.Invoice ?? []);
    if (changed.length >= CDC_MAX_RECORDS) return null;
    return changed.filter((i) => i.status === "Deleted").map((i) => i.Id);
  }

  async function customers(session: AccountingSession, ids: string[]): Promise<Map<string, QbCustomer>> {
    const found = new Map<string, QbCustomer>();
    for (const chunk of chunks(ids, ID_CHUNK)) {
      // Queries leave out inactive (finished) jobs unless asked for both.
      const rows = await queryAll<QbCustomer>(session, "Customer", `Id IN (${quoted(chunk)}) AND Active IN (true, false)`);
      for (const c of rows) found.set(c.Id, c);
    }
    return found;
  }

  return {
    provider: "quickbooks",

    authorizeUrl(state, redirectUri) {
      const params = new URLSearchParams({
        client_id: env().QUICKBOOKS_CLIENT_ID ?? "",
        response_type: "code",
        scope: "com.intuit.quickbooks.accounting",
        redirect_uri: redirectUri,
        state,
      });
      return `${AUTHORIZE_URL}?${params}`;
    },

    exchangeCode: (code, redirectUri) => token({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),

    refresh: (refreshToken) => token({ grant_type: "refresh_token", refresh_token: refreshToken }),

    async companyName(session) {
      const body = await get<{ CompanyInfo?: { CompanyName?: string } }>(
        session,
        `companyinfo/${encodeURIComponent(session.externalCompanyId)}`,
      );
      return body.CompanyInfo?.CompanyName ?? null;
    },

    async fetchInvoices(session, since) {
      let from = since && now().getTime() - since.getTime() <= CDC_LIMIT_MS ? since : null;
      let deleted: string[] = [];
      if (from) {
        const ids = await deletedSince(session, from);
        if (ids) deleted = ids;
        else from = null;
      }
      const raw = await queryAll<QbInvoice>(
        session,
        "Invoice",
        from ? `Metadata.LastUpdatedTime >= '${from.toISOString()}'` : "",
      );
      const ids = [...new Set(raw.flatMap((i) => i.CustomerRef?.value ?? []))];
      const byId = await customers(session, ids);
      return {
        invoices: [
          ...raw.map((i) => toInvoice(i, byId.get(i.CustomerRef?.value ?? ""))),
          ...deleted.map(deletedInvoice),
        ],
        complete: from === null,
      };
    },

    async fetchPaymentDates(session, paymentIds) {
      const dates = new Map<string, Ymd>();
      for (const chunk of chunks(paymentIds, ID_CHUNK)) {
        const rows = await queryAll<{ Id: string; TxnDate?: string }>(session, "Payment", `Id IN (${quoted(chunk)})`);
        for (const p of rows) if (p.TxnDate) dates.set(p.Id, p.TxnDate);
      }
      return dates;
    },

    async revoke(refreshToken) {
      const res = await send(REVOKE_URL, {
        method: "POST",
        headers: { Authorization: basicAuth(), Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ token: refreshToken }),
      });
      if (!res.ok) throw new AccountingApiError(`QuickBooks disconnect failed (${res.status})`, res.status);
    },
  };
}
