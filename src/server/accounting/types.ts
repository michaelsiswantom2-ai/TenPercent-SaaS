import "server-only";
import type { Provider } from "@/db/schema";
import type { Ymd } from "@/lib/dates";

export interface TokenSet {
  accessToken: string;
  /** Providers may rotate this on every refresh; always store the newest. */
  refreshToken: string;
  accessTokenExpiresAt: Date;
}

/** What an API call needs: a live token and which set of books. */
export interface AccountingSession {
  accessToken: string;
  externalCompanyId: string;
}

export interface NeutralLine {
  amountCents: number;
  description: string;
  itemName: string;
  accountName: string;
}

export interface NeutralInvoice {
  externalId: string;
  docNumber: string | null;
  date: Ymd | null;
  customerId: string;
  customerName: string;
  customerEmail: string | null;
  /** Set when the books track the job under the customer. */
  jobName: string | null;
  totalCents: number;
  balanceCents: number;
  lines: NeutralLine[];
  /** Voided or deleted: it no longer counts for anything. */
  voided: boolean;
  /** Payments applied to this invoice, for looking up their dates. */
  paymentIds: string[];
  lastPaymentOn: Ymd | null;
}

export interface InvoiceBatch {
  invoices: NeutralInvoice[];
  /** True when this is every invoice in the books, so anything missing is gone. */
  complete: boolean;
}

/** One accounting product. Adding another means writing one of these. */
export interface AccountingConnector {
  provider: Provider;
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  companyName(session: AccountingSession): Promise<string | null>;
  /** Invoices changed since `since`, or all of them when it is null or too old to ask for changes. */
  fetchInvoices(session: AccountingSession, since: Date | null): Promise<InvoiceBatch>;
  /** Payment date by payment id. */
  fetchPaymentDates(session: AccountingSession, paymentIds: string[]): Promise<Map<string, Ymd>>;
  revoke(refreshToken: string): Promise<void>;
}

/** The user's permission is gone; only reconnecting fixes it. */
export class AccountingAuthError extends Error {}

export class AccountingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
