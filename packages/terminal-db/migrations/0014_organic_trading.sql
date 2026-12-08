CREATE TABLE "organic_trading" (
	"market" text PRIMARY KEY NOT NULL,
	"quote_mint" text NOT NULL,
	"counted_at" timestamp with time zone NOT NULL,
	"counts" jsonb NOT NULL
);
