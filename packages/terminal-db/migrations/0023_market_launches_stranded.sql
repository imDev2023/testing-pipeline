ALTER TABLE "market_launches" ADD COLUMN "stranded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Every UBC launch kept before this was read from Pipeline UBC 1.2 to 1.4's layout, which 1.5 refuses
-- (#471), so it is stranded: it never comes to refund, as terminal-indexer's `refundsFrom` says, and one
-- refunding already keeps its epoch.
UPDATE "market_launches" SET "stranded" = true, "refunds_from" = CASE WHEN "status" = 'refunding' THEN "refunds_from" ELSE NULL END WHERE "kind" = 'ubc';
