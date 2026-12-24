ALTER TABLE "trades" ADD COLUMN "integrator_fee_mint" text;--> statement-breakpoint
-- Every router before Pipeline 0.7.1 took the integrator fee in the input mint (#465).
UPDATE "trades" SET "integrator_fee_mint" = "input_mint" WHERE "integrator_fee_mint" IS NULL;
