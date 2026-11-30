CREATE TABLE "canary_summaries" (
	"market" text NOT NULL,
	"program" text NOT NULL,
	"deploy_slot" bigint NOT NULL,
	"stamp" text NOT NULL,
	"summary" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canary_summaries_market_program_deploy_slot_pk" PRIMARY KEY("market","program","deploy_slot")
);
