CREATE TABLE "email_log" (
	"id" text PRIMARY KEY NOT NULL,
	"bucket" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trial_used" (
	"email_hash" text PRIMARY KEY NOT NULL,
	"trial_ends_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chase_message" ADD COLUMN "basis" text;--> statement-breakpoint
ALTER TABLE "chase_message" ADD COLUMN "auto_approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "last_run_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "email_log_bucket_idx" ON "email_log" USING btree ("bucket","created_at");