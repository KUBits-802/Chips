CREATE TABLE "challenge_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"challenge_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"text" text NOT NULL,
	"keystrokes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_ms" integer NOT NULL,
	"wpm" double precision NOT NULL,
	"accuracy" double precision NOT NULL,
	"score" double precision NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "challenge_attempts_one_per_entrant" UNIQUE("challenge_id","player_id"),
	CONSTRAINT "challenge_attempts_duration_positive" CHECK ("challenge_attempts"."duration_ms" >= 1),
	CONSTRAINT "challenge_attempts_score_non_negative" CHECK ("challenge_attempts"."score" >= 0 and "challenge_attempts"."accuracy" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "challenge_entrants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"challenge_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"transaction_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "challenge_entrants_one_seat" UNIQUE("challenge_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"text" text NOT NULL,
	"prize" bigint NOT NULL,
	"entry_fee" bigint NOT NULL,
	"opens_at" timestamp with time zone NOT NULL,
	"closes_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"winner_id" uuid,
	"winning_attempt_id" uuid,
	"payout_transaction_id" uuid,
	"cancel_reason" text,
	"settled_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "challenges_prize_positive" CHECK ("challenges"."prize" >= 1),
	CONSTRAINT "challenges_fee_non_negative" CHECK ("challenges"."entry_fee" >= 0),
	CONSTRAINT "challenges_window_ordered" CHECK ("challenges"."closes_at" > "challenges"."opens_at"),
	CONSTRAINT "challenges_status" CHECK ("challenges"."status" in ('open', 'running', 'settled', 'cancelled')),
	CONSTRAINT "challenges_cancelled_has_reason" CHECK (("challenges"."status" = 'cancelled') = ("challenges"."cancel_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "challenge_attempts" ADD CONSTRAINT "challenge_attempts_challenge_id_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_attempts" ADD CONSTRAINT "challenge_attempts_player_id_accounts_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_entrants" ADD CONSTRAINT "challenge_entrants_challenge_id_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_entrants" ADD CONSTRAINT "challenge_entrants_player_id_accounts_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_entrants" ADD CONSTRAINT "challenge_entrants_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_created_by_accounts_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_winner_id_accounts_id_fk" FOREIGN KEY ("winner_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_winning_attempt_id_challenge_attempts_id_fk" FOREIGN KEY ("winning_attempt_id") REFERENCES "public"."challenge_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_payout_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("payout_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_attempts_rank_idx" ON "challenge_attempts" USING btree ("challenge_id","score");--> statement-breakpoint
CREATE INDEX "challenge_entrants_player_idx" ON "challenge_entrants" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "challenges_season_status_idx" ON "challenges" USING btree ("season_id","status");--> statement-breakpoint
CREATE INDEX "challenges_close_idx" ON "challenges" USING btree ("closes_at");--> statement-breakpoint
CREATE FUNCTION "challenge_entrants_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'challenge_entrants is append-only'; END $$;--> statement-breakpoint
CREATE TRIGGER "challenge_entrants_append_only" BEFORE UPDATE OR DELETE ON "challenge_entrants" FOR EACH ROW EXECUTE FUNCTION "challenge_entrants_append_only"();--> statement-breakpoint
CREATE TRIGGER "challenge_entrants_no_truncate" BEFORE TRUNCATE ON "challenge_entrants" FOR EACH STATEMENT EXECUTE FUNCTION "challenge_entrants_append_only"();--> statement-breakpoint
CREATE FUNCTION "challenge_attempts_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'challenge_attempts is append-only'; END $$;--> statement-breakpoint
CREATE TRIGGER "challenge_attempts_append_only" BEFORE UPDATE OR DELETE ON "challenge_attempts" FOR EACH ROW EXECUTE FUNCTION "challenge_attempts_append_only"();--> statement-breakpoint
CREATE TRIGGER "challenge_attempts_no_truncate" BEFORE TRUNCATE ON "challenge_attempts" FOR EACH STATEMENT EXECUTE FUNCTION "challenge_attempts_append_only"();