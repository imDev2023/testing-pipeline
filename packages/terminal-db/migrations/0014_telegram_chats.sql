CREATE TABLE "telegram_chats" (
	"chat_id" bigint PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"new_strategy_alerts" boolean DEFAULT false NOT NULL,
	"new_market_alerts" boolean DEFAULT false NOT NULL,
	"market_filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telegram_watch_list" (
	"chat_id" bigint NOT NULL,
	"address" text NOT NULL,
	"kind" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_watch_list_chat_id_address_pk" PRIMARY KEY("chat_id","address")
);
--> statement-breakpoint
ALTER TABLE "telegram_watch_list" ADD CONSTRAINT "telegram_watch_list_chat_id_telegram_chats_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."telegram_chats"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telegram_watch_list_address" ON "telegram_watch_list" USING btree ("address");