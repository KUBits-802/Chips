CREATE TABLE "payment_request_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"payer_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"transaction_id" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "payment_request_shares_transaction_id_unique" UNIQUE("transaction_id"),
	CONSTRAINT "payment_request_shares_one_per_payer" UNIQUE("request_id","payer_id"),
	CONSTRAINT "payment_request_shares_status" CHECK ("payment_request_shares"."status" in ('pending', 'paid', 'declined', 'expired', 'cancelled')),
	CONSTRAINT "payment_request_shares_paid_has_transaction" CHECK (("payment_request_shares"."status" = 'paid') = ("payment_request_shares"."transaction_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "payment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"game_tag" text NOT NULL,
	"game_tag_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payment_requests_amount_positive" CHECK ("payment_requests"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_request_shares" ADD CONSTRAINT "payment_request_shares_request_id_payment_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."payment_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request_shares" ADD CONSTRAINT "payment_request_shares_payer_id_accounts_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_request_shares" ADD CONSTRAINT "payment_request_shares_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_requester_id_accounts_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_request_shares_payer_idx" ON "payment_request_shares" USING btree ("payer_id","status");--> statement-breakpoint
CREATE INDEX "payment_requests_requester_idx" ON "payment_requests" USING btree ("requester_id","created_at");