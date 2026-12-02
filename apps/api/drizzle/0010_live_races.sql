ALTER TABLE "challenges" ADD COLUMN "mode" text DEFAULT 'async' NOT NULL;--> statement-breakpoint
ALTER TABLE "challenges" ADD COLUMN "starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "challenges" ADD COLUMN "time_limit_ms" integer;--> statement-breakpoint
ALTER TABLE "challenges" ADD COLUMN "revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_mode" CHECK ("challenges"."mode" in ('async', 'race'));--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_race_fields_iff_race" CHECK (("challenges"."mode" = 'race') = ("challenges"."time_limit_ms" is not null));--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_async_has_no_race_clock" CHECK ("challenges"."mode" = 'race' or ("challenges"."starts_at" is null and "challenges"."revealed_at" is null));--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_time_limit_positive" CHECK ("challenges"."time_limit_ms" is null or "challenges"."time_limit_ms" > 0);--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_reveal_after_start" CHECK ("challenges"."revealed_at" is null or "challenges"."starts_at" is not null);