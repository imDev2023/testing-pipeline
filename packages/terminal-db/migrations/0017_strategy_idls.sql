CREATE TABLE "strategy_idls" (
	"program" text NOT NULL,
	"deploy_slot" bigint NOT NULL,
	"uri" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"errors" text[] NOT NULL,
	"url" text,
	"sha256" text,
	"idl" text,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "strategy_idls_program_deploy_slot_pk" PRIMARY KEY("program","deploy_slot")
);
