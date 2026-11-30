CREATE TABLE "market_launches" (
	"market" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"progress_ppm" integer NOT NULL,
	"refunds_from" timestamp with time zone,
	"graduated_market" text,
	"read_slot" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "market_launches_status" ON "market_launches" USING btree ("status");