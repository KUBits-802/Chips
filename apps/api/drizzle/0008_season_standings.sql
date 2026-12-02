CREATE TABLE "season_standings" (
	"season_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"username" text NOT NULL,
	"rank" integer NOT NULL,
	"final_balance" bigint NOT NULL,
	CONSTRAINT "season_standings_one_per_player" UNIQUE("season_id","player_id"),
	CONSTRAINT "season_standings_balance_non_negative" CHECK ("season_standings"."final_balance" >= 0)
);
--> statement-breakpoint
ALTER TABLE "season_standings" ADD CONSTRAINT "season_standings_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_standings" ADD CONSTRAINT "season_standings_player_id_accounts_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "season_standings_rank_idx" ON "season_standings" USING btree ("season_id","rank");--> statement-breakpoint
CREATE FUNCTION "season_standings_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'season_standings is append-only'; END $$;--> statement-breakpoint
CREATE TRIGGER "season_standings_append_only" BEFORE UPDATE OR DELETE ON "season_standings" FOR EACH ROW EXECUTE FUNCTION "season_standings_append_only"();--> statement-breakpoint
CREATE TRIGGER "season_standings_no_truncate" BEFORE TRUNCATE ON "season_standings" FOR EACH STATEMENT EXECUTE FUNCTION "season_standings_append_only"();