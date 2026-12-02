CREATE TABLE "loan_repayments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"loan_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"transaction_id" uuid NOT NULL,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_repayments_positive" CHECK ("loan_repayments"."amount" >= 1)
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"lender_id" uuid NOT NULL,
	"borrower_id" uuid NOT NULL,
	"principal" bigint NOT NULL,
	"interest_percent" integer NOT NULL,
	"total_owed" bigint NOT NULL,
	"due_at" timestamp with time zone,
	"terms" text DEFAULT '' NOT NULL,
	"lender_signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'offered' NOT NULL,
	"borrower_signed_at" timestamp with time zone,
	"disbursement_transaction_id" uuid,
	"repaid" bigint DEFAULT 0 NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "loans_distinct_parties" CHECK ("loans"."lender_id" <> "loans"."borrower_id"),
	CONSTRAINT "loans_principal_positive" CHECK ("loans"."principal" >= 1),
	CONSTRAINT "loans_interest_range" CHECK ("loans"."interest_percent" between 0 and 50),
	CONSTRAINT "loans_total_owed_formula" CHECK ("loans"."total_owed" = "loans"."principal" + ("loans"."principal" * "loans"."interest_percent" + 99) / 100),
	CONSTRAINT "loans_repaid_range" CHECK ("loans"."repaid" between 0 and "loans"."total_owed"),
	CONSTRAINT "loans_repaid_iff_cleared" CHECK (("loans"."status" = 'repaid') = ("loans"."repaid" = "loans"."total_owed")),
	CONSTRAINT "loans_signed_iff_started" CHECK (("loans"."borrower_signed_at" is not null) = ("loans"."status" in ('active', 'repaid', 'written_off')))
);
--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_lender_id_accounts_id_fk" FOREIGN KEY ("lender_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_borrower_id_accounts_id_fk" FOREIGN KEY ("borrower_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_disbursement_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("disbursement_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loan_repayments_loan_idx" ON "loan_repayments" USING btree ("loan_id","id");--> statement-breakpoint
CREATE INDEX "loans_lender_idx" ON "loans" USING btree ("lender_id");--> statement-breakpoint
CREATE INDEX "loans_borrower_idx" ON "loans" USING btree ("borrower_id");--> statement-breakpoint
CREATE INDEX "loans_season_status_idx" ON "loans" USING btree ("season_id","status");--> statement-breakpoint
CREATE FUNCTION "loans_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'loans cannot be deleted';
  END IF;
  -- The contract terms never change, signed or not.
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.season_id IS DISTINCT FROM OLD.season_id
    OR NEW.lender_id IS DISTINCT FROM OLD.lender_id
    OR NEW.borrower_id IS DISTINCT FROM OLD.borrower_id
    OR NEW.principal IS DISTINCT FROM OLD.principal
    OR NEW.interest_percent IS DISTINCT FROM OLD.interest_percent
    OR NEW.total_owed IS DISTINCT FROM OLD.total_owed
    OR NEW.due_at IS DISTINCT FROM OLD.due_at
    OR NEW.terms IS DISTINCT FROM OLD.terms
    OR NEW.lender_signed_at IS DISTINCT FROM OLD.lender_signed_at THEN
    RAISE EXCEPTION 'loan terms are immutable';
  END IF;
  -- Signatures and the disbursement are set once.
  IF OLD.borrower_signed_at IS NOT NULL AND NEW.borrower_signed_at IS DISTINCT FROM OLD.borrower_signed_at THEN
    RAISE EXCEPTION 'loan signatures are immutable';
  END IF;
  IF OLD.disbursement_transaction_id IS NOT NULL AND NEW.disbursement_transaction_id IS DISTINCT FROM OLD.disbursement_transaction_id THEN
    RAISE EXCEPTION 'loan disbursement is immutable';
  END IF;
  IF OLD.closed_at IS NOT NULL AND NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
    RAISE EXCEPTION 'loan close time is immutable';
  END IF;
  -- Status only moves forward: offered -> active | declined | cancelled, active -> repaid | written_off.
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'offered' AND NEW.status IN ('active', 'declined', 'cancelled'))
    OR (OLD.status = 'active' AND NEW.status IN ('repaid', 'written_off'))
  ) THEN
    RAISE EXCEPTION 'invalid loan status change % -> %', OLD.status, NEW.status;
  END IF;
  -- Repayments only add up, and only while the loan is active.
  IF NEW.repaid < OLD.repaid THEN
    RAISE EXCEPTION 'repaid can only grow';
  END IF;
  IF NEW.repaid <> OLD.repaid AND OLD.status <> 'active' THEN
    RAISE EXCEPTION 'only an active loan can be repaid';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "loans_guard_row" BEFORE UPDATE OR DELETE ON "loans" FOR EACH ROW EXECUTE FUNCTION "loans_guard"();
--> statement-breakpoint
CREATE FUNCTION "loan_repayments_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'loan_repayments is append-only'; END $$;
--> statement-breakpoint
CREATE TRIGGER "loan_repayments_no_update_delete" BEFORE UPDATE OR DELETE ON "loan_repayments" FOR EACH ROW EXECUTE FUNCTION "loan_repayments_append_only"();
--> statement-breakpoint
CREATE TRIGGER "loan_repayments_no_truncate" BEFORE TRUNCATE ON "loan_repayments" FOR EACH STATEMENT EXECUTE FUNCTION "loan_repayments_append_only"();
--> statement-breakpoint
CREATE TRIGGER "loans_no_truncate" BEFORE TRUNCATE ON "loans" FOR EACH STATEMENT EXECUTE FUNCTION "loan_repayments_append_only"();
