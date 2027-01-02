import { relations, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const cents = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();

/* ---------- Sign-in (shape required by Better Auth) ---------- */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: at("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/* ---------- The subcontractor's business ---------- */

export const company = pgTable("company", {
  id: id(),
  /** One company per login for now. */
  ownerId: text("owner_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  senderName: text("sender_name").notNull(),
  /** GC replies go here, never to us. */
  replyToEmail: text("reply_to_email").notNull(),
  phone: text("phone"),
  /** Postal address; goes in the footer of every chase email. */
  address: text("address"),
  timezone: text("timezone").notNull().default("America/Chicago"),
  /** When true, the first three chase emails send without approval. Firm ones never do. */
  autoSend: boolean("auto_send").notNull().default(false),

  trialEndsAt: at("trial_ends_at").notNull(),
  stripeCustomerId: text("stripe_customer_id").unique(),
  stripeSubscriptionId: text("stripe_subscription_id"),
  /** Stripe's own status string, or null before checkout. */
  subscriptionStatus: text("subscription_status"),
  plan: text("plan"),
  currentPeriodEnd: at("current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  /** `created` of the newest Stripe event applied, so late events can't roll state back. */
  stripeEventAt: at("stripe_event_at"),

  /** Last finished daily run, so a run that ran out of time picks up the rest. */
  lastRunAt: at("last_run_at"),

  createdAt: createdAt(),
});

export const contractor = pgTable(
  "contractor",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    contactName: text("contact_name"),
    contactEmail: text("contact_email"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("contractor_company_name_uq").on(t.companyId, sql`lower(${t.name})`)],
);

export type Sector = "private" | "public";
export type ChaseState = "off" | "on" | "paused";

export const project = pgTable(
  "project",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    contractorId: text("contractor_id")
      .notNull()
      .references(() => contractor.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    jobNumber: text("job_number"),
    /** Two-letter code of the state the JOB is in. */
    state: text("state").notNull(),
    sector: text("sector").$type<Sector>().notNull().default("private"),
    /** Overrides the GC's default contact for this job. */
    contactName: text("contact_name"),
    contactEmail: text("contact_email"),

    /** Last day the sub furnished labor or materials. Claim clocks run from here. */
    completedOn: date("completed_on"),
    substantialCompletionOn: date("substantial_completion_on"),
    finalCompletionOn: date("final_completion_on"),
    gcPaidOn: date("gc_paid_on"),
    /** Release date written in the subcontract. Wins over the state rule. */
    contractReleaseOn: date("contract_release_on"),
    /** Date the GC promised to pay. Holds the chase until just after it. */
    promisedOn: date("promised_on"),

    chaseState: text("chase_state").$type<ChaseState>().notNull().default("off"),
    pausedReason: text("paused_reason"),
    /** Closed by hand, e.g. written off. Paid-in-full is derived, not stored. */
    closedAt: at("closed_at"),
    closedReason: text("closed_reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("project_company_idx").on(t.companyId),
    index("project_contractor_idx").on(t.contractorId),
  ],
);

export type EntrySource = "manual" | "csv" | "quickbooks";

/** Money held back from one invoice or pay application. */
export const retainageItem = pgTable(
  "retainage_item",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    invoiceNumber: text("invoice_number"),
    invoicedOn: date("invoiced_on"),
    billedCents: cents("billed_cents").notNull().default(0),
    retainedCents: cents("retained_cents").notNull(),
    source: text("source").$type<EntrySource>().notNull().default("manual"),
    /** Stable id from the source system; makes re-imports update instead of duplicate. */
    externalId: text("external_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("retainage_item_project_idx").on(t.projectId),
    uniqueIndex("retainage_item_external_uq").on(t.companyId, t.source, t.externalId),
  ],
);

/**
 * Retainage money received. Recorded against the job, not an invoice, because
 * one check often covers dozens of invoices.
 */
export const release = pgTable(
  "release",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    amountCents: cents("amount_cents").notNull(),
    receivedOn: date("received_on").notNull(),
    note: text("note"),
    source: text("source").$type<EntrySource>().notNull().default("manual"),
    externalId: text("external_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("release_project_idx").on(t.projectId),
    uniqueIndex("release_external_uq").on(t.companyId, t.source, t.externalId),
  ],
);

export const closeoutItem = pgTable(
  "closeout_item",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    sort: integer("sort").notNull().default(0),
    doneAt: at("done_at"),
  },
  (t) => [index("closeout_item_project_idx").on(t.projectId)],
);

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

/** Small closeout PDFs, attached to the chase emails. */
export const projectFile = pgTable(
  "project_file",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    content: bytea("content").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("project_file_project_idx").on(t.projectId)],
);

/* ---------- The chase ---------- */

export type MessageStatus =
  | "draft" // waiting for the sub to approve
  | "approved" // will go out on the next send
  | "sending" // claimed by a sender
  | "sent"
  | "failed" // certainly not delivered to the provider
  | "unknown" // may have gone out; only the sub decides what happens next
  | "skipped" // the sub chose not to send this step
  | "cancelled"; // no longer needed (paid, closed, switched off)

export const chaseMessage = pgTable(
  "chase_message",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    /** 0-based position in CHASE_STEPS. */
    step: integer("step").notNull(),
    status: text("status").$type<MessageStatus>().notNull().default("draft"),
    dueOn: date("due_on").notNull(),
    toEmail: text("to_email").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    /** What the message was written from. If the job no longer matches, it must not be sent. */
    basis: text("basis"),
    /** Approved by the auto-send setting, not by a person. */
    autoApproved: boolean("auto_approved").notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    claimedAt: at("claimed_at"),
    sentAt: at("sent_at"),
    providerId: text("provider_id"),
    /** Delivery result reported later by the email provider. */
    delivery: text("delivery").$type<"delivered" | "bounced" | "complained">(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [
    index("chase_message_project_idx").on(t.projectId),
    index("chase_message_status_idx").on(t.status),
    index("chase_message_provider_idx").on(t.providerId),
    // A cancelled step may be drafted again; otherwise each step exists once per job.
    uniqueIndex("chase_message_step_uq")
      .on(t.projectId, t.step)
      .where(sql`${t.status} <> 'cancelled'`),
  ],
);

/**
 * One row per email sent, per limit it counts against. Kept apart from jobs and
 * companies so deleting either doesn't reset a limit. Rows are cleared after two days.
 */
export const emailLog = pgTable(
  "email_log",
  {
    id: id(),
    /** e.g. "company:<id>", "trials", "signin:<hash>" */
    bucket: text("bucket").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("email_log_bucket_idx").on(t.bucket, t.createdAt)],
);

/** Trials already started, by hashed email, so a new account doesn't start another. */
export const trialUsed = pgTable("trial_used", {
  emailHash: text("email_hash").primaryKey(),
  trialEndsAt: at("trial_ends_at").notNull(),
});

/** Deadline warnings already emailed to the sub, so each goes out once. */
export const alertSent = pgTable(
  "alert_sent",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    /** e.g. "lien:2027-03-01:14" */
    key: text("key").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("alert_sent_uq").on(t.projectId, t.key)],
);

export const activity = pgTable(
  "activity",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => project.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("activity_project_idx").on(t.projectId, t.createdAt)],
);

/* ---------- Accounting sync ---------- */

export type Provider = "quickbooks"; // MYOB and Xero plug in here later

export const accountingConnection = pgTable(
  "accounting_connection",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    provider: text("provider").$type<Provider>().notNull(),
    /** QuickBooks realmId. */
    externalCompanyId: text("external_company_id").notNull(),
    externalCompanyName: text("external_company_name"),
    /** AES-256-GCM, see lib/crypto.ts. */
    accessTokenEnc: text("access_token_enc").notNull(),
    refreshTokenEnc: text("refresh_token_enc").notNull(),
    accessTokenExpiresAt: at("access_token_expires_at").notNull(),
    status: text("status").$type<"connected" | "needs_reconnect">().notNull().default("connected"),
    /** Changes up to this time have been synced. null = full sync needed. */
    syncedThrough: at("synced_through"),
    /** Set while a sync runs; stale locks expire. */
    lockedAt: at("locked_at"),
    lastSyncAt: at("last_sync_at"),
    /** Last try, worked or not, so one that keeps failing goes to the back of the line. */
    lastAttemptAt: at("last_attempt_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("accounting_connection_uq").on(t.companyId, t.provider),
    index("accounting_connection_external_idx").on(t.provider, t.externalCompanyId),
  ],
);

/** A customer or job in the accounting tool, and the TenPercent job it maps to. */
export const externalJob = pgTable(
  "external_job",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    provider: text("provider").$type<Provider>().notNull(),
    externalId: text("external_id").notNull(),
    customerName: text("customer_name").notNull(),
    jobName: text("job_name"),
    contactEmail: text("contact_email"),
    projectId: text("project_id").references(() => project.id, { onDelete: "set null" }),
    ignored: boolean("ignored").notNull().default(false),
  },
  (t) => [uniqueIndex("external_job_uq").on(t.companyId, t.provider, t.externalId)],
);

/** One accounting invoice that involves retainage, as last seen. */
export const externalInvoice = pgTable(
  "external_invoice",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    provider: text("provider").$type<Provider>().notNull(),
    externalId: text("external_id").notNull(),
    externalJobId: text("external_job_id")
      .notNull()
      .references(() => externalJob.id, { onDelete: "cascade" }),
    docNumber: text("doc_number"),
    invoicedOn: date("invoiced_on"),
    billedCents: cents("billed_cents").notNull(),
    /** Retainage this invoice holds back. */
    retainedCents: cents("retained_cents").notNull().default(0),
    /** Retainage money received through this invoice. */
    releasedCents: cents("released_cents").notNull().default(0),
    releasedOn: date("released_on"),
    /** How we decided it involves retainage; shown to the user. */
    basis: text("basis").$type<"retainage_line" | "short_paid" | "release_invoice">().notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("external_invoice_uq").on(t.companyId, t.provider, t.externalId),
    index("external_invoice_job_idx").on(t.externalJobId),
  ],
);

/** Addresses nobody may email through us: they reported spam or asked us to stop. */
export const blockedEmail = pgTable("blocked_email", {
  /** Lower case. */
  email: text("email").primaryKey(),
  reason: text("reason").notNull(),
  createdAt: createdAt(),
});

/** Webhook events already handled (Stripe, Resend). */
export const webhookEvent = pgTable("webhook_event", {
  id: text("id").primaryKey(),
  createdAt: createdAt(),
});

/* ---------- Relations ---------- */

export const projectRelations = relations(project, ({ one, many }) => ({
  company: one(company, { fields: [project.companyId], references: [company.id] }),
  contractor: one(contractor, { fields: [project.contractorId], references: [contractor.id] }),
  items: many(retainageItem),
  releases: many(release),
  closeout: many(closeoutItem),
  messages: many(chaseMessage),
}));
export const contractorRelations = relations(contractor, ({ many }) => ({ projects: many(project) }));
export const itemRelations = relations(retainageItem, ({ one }) => ({
  project: one(project, { fields: [retainageItem.projectId], references: [project.id] }),
}));
export const releaseRelations = relations(release, ({ one }) => ({
  project: one(project, { fields: [release.projectId], references: [project.id] }),
}));
export const closeoutRelations = relations(closeoutItem, ({ one }) => ({
  project: one(project, { fields: [closeoutItem.projectId], references: [project.id] }),
}));
export const messageRelations = relations(chaseMessage, ({ one }) => ({
  project: one(project, { fields: [chaseMessage.projectId], references: [project.id] }),
}));

export type Company = typeof company.$inferSelect;
export type Contractor = typeof contractor.$inferSelect;
export type Project = typeof project.$inferSelect;
export type RetainageItem = typeof retainageItem.$inferSelect;
export type Release = typeof release.$inferSelect;
export type CloseoutItem = typeof closeoutItem.$inferSelect;
export type ChaseMessage = typeof chaseMessage.$inferSelect;
export type AccountingConnection = typeof accountingConnection.$inferSelect;
export type ExternalJob = typeof externalJob.$inferSelect;
export type ExternalInvoice = typeof externalInvoice.$inferSelect;
