CREATE TABLE "verified_builds" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "verified_builds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"program" text NOT NULL,
	"deploy_slot" bigint NOT NULL,
	"lead" text NOT NULL,
	"repository" text NOT NULL,
	"lead_commit" text NOT NULL,
	"path" text NOT NULL,
	"build_args" jsonb NOT NULL,
	"request" text NOT NULL,
	"attempts" smallint DEFAULT 1 NOT NULL,
	"run_id" bigint,
	"status" text NOT NULL,
	"outcome" text,
	"commit" text,
	"built_sha256" text,
	"onchain_sha256" text,
	"detail" text,
	"source" jsonb,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "verified_builds_request_unique" UNIQUE("request")
);
--> statement-breakpoint
ALTER TABLE "explainer_keys" ADD COLUMN "verified_source_sha256" text;--> statement-breakpoint
CREATE UNIQUE INDEX "verified_builds_lead" ON "verified_builds" USING btree ("program","deploy_slot","repository","lead_commit","path");--> statement-breakpoint
CREATE INDEX "verified_builds_running" ON "verified_builds" USING btree ("requested_at") WHERE status in ('dispatched', 'running');