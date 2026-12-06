CREATE TABLE "canary_attestations" (
	"market" text NOT NULL,
	"program" text NOT NULL,
	"deploy_slot" bigint NOT NULL,
	"address" text NOT NULL,
	"credential" text NOT NULL,
	"schema" text NOT NULL,
	"run_slot" bigint NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"signature" text NOT NULL,
	"written_slot" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canary_attestations_market_program_deploy_slot_pk" PRIMARY KEY("market","program","deploy_slot")
);
