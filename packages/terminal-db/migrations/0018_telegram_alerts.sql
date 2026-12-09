CREATE TABLE "telegram_alerts" (
	"key" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"payload" jsonb NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"queued_at" timestamp with time zone,
	"fanned_out_at" timestamp with time zone,
	"messages" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telegram_deliveries" (
	"alert_key" text NOT NULL,
	"chat_id" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"claimed_until" timestamp with time zone,
	"queued_at" timestamp with time zone NOT NULL,
	"message_id" bigint,
	"sent_at" timestamp with time zone,
	CONSTRAINT "telegram_deliveries_alert_key_chat_id_pk" PRIMARY KEY("alert_key","chat_id")
);
--> statement-breakpoint
ALTER TABLE "telegram_deliveries" ADD CONSTRAINT "telegram_deliveries_alert_key_telegram_alerts_key_fk" FOREIGN KEY ("alert_key") REFERENCES "public"."telegram_alerts"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telegram_alerts_unsent" ON "telegram_alerts" USING btree ("queued_at") WHERE fanned_out_at is null;--> statement-breakpoint
CREATE INDEX "telegram_deliveries_pending" ON "telegram_deliveries" USING btree ("queued_at") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "telegram_deliveries_chat" ON "telegram_deliveries" USING btree ("chat_id");