<script lang="ts">
  import { onMount } from "svelte";
  import { MAX_INTEREST_PERCENT, TERMS_MAX_LENGTH, totalOwed } from "@chips/core";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Amount, Button, ErrorText, Field, Input, toast } from "#lib/ui/index.ts";
  import { endOfBangkokDay, type LoanDetail } from "./status.ts";

  let { onoffered, initialBorrower = "" }: { onoffered: (loan: LoanDetail) => void; initialBorrower?: string } = $props();

  // svelte-ignore state_referenced_locally
  let borrower = $state(initialBorrower);
  let principal = $state("");
  let interest = $state("0");
  let dueDate = $state("");
  let terms = $state("");
  let recipients = $state<string[]>([]);
  let error = $state<string | null>(null);
  let fieldError = $state<{ borrower?: string; principal?: string; interest?: string; due?: string; terms?: string }>({});
  let sending = $state(false);

  const fieldFor: Record<string, keyof typeof fieldError> = {
    borrower_required: "borrower",
    borrower_not_found: "borrower",
    borrower_is_admin: "borrower",
    borrower_not_active: "borrower",
    cannot_lend_to_self: "borrower",
    invalid_amount: "principal",
    invalid_interest: "interest",
    invalid_due_date: "due",
    terms_too_long: "terms",
  };

  const whole = (raw: string): number => (/^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN);
  const principalValue = $derived(whole(principal));
  const interestValue = $derived(whole(interest === "" ? "0" : interest));
  /** The same rule the server applies (core `totalOwed`, interest rounded up). Null until both numbers are valid. */
  const total = $derived(
    Number.isSafeInteger(principalValue) && principalValue >= 1 && interestValue >= 0 && interestValue <= MAX_INTEREST_PERCENT
      ? totalOwed(principalValue, interestValue)
      : null,
  );

  // Today in Bangkok, the earliest due date the date picker offers.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

  onMount(async () => {
    const who = await api.api.transfers.recipients.get();
    if (who.data) recipients = who.data.players.map((p) => p.username);
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    fieldError = {};
    sending = true;
    const { data, error: failure } = await api.api.loans.post({
      borrower,
      principal: principalValue,
      interestPercent: interestValue,
      ...(dueDate ? { dueAt: endOfBangkokDay(dueDate) } : {}),
      ...(terms.trim() ? { terms } : {}),
    });
    sending = false;
    if (failure || !data) {
      const raw = failure?.value as { error?: string } | undefined;
      const message = messageForFailure(failure);
      const field = raw?.error ? fieldFor[raw.error] : undefined;
      if (field) fieldError = { [field]: message };
      else error = message;
      return;
    }
    toast(`Offer sent to ${data.borrower}`, { description: "Your chips move only if they sign." });
    onoffered(data);
  }
</script>

<form onsubmit={submit} class="flex flex-col gap-4" data-testid="offer-form">
  <Field label="Lend to" error={fieldError.borrower}>
    <Input bind:value={borrower} list="loan-borrowers" placeholder="username" autocomplete="off" autocapitalize="none" invalid={!!fieldError.borrower} />
  </Field>
  <datalist id="loan-borrowers">
    {#each recipients as name (name)}<option value={name}></option>{/each}
  </datalist>

  <div class="grid grid-cols-2 gap-3">
    <Field label="Principal" error={fieldError.principal}>
      <Input bind:value={principal} inputmode="numeric" placeholder="0" class="tabular" autocomplete="off" invalid={!!fieldError.principal} />
    </Field>
    <Field label={`Interest % (0 to ${MAX_INTEREST_PERCENT})`} error={fieldError.interest}>
      <Input bind:value={interest} inputmode="numeric" placeholder="0" class="tabular" autocomplete="off" invalid={!!fieldError.interest} />
    </Field>
  </div>

  <div class="rounded-card border border-border bg-surface-2 p-3" data-testid="offer-total">
    <div class="flex items-baseline justify-between">
      <span class="text-sm text-muted">Total owed</span>
      {#if total !== null}<Amount value={total} size="lg" />{:else}<span class="text-muted">—</span>{/if}
    </div>
    <p class="mt-1 text-xs text-muted">Principal plus flat interest, added once and rounded up to a whole chip.</p>
  </div>

  <Field label="Due date (optional)" error={fieldError.due}>
    <Input bind:value={dueDate} type="date" min={today} invalid={!!fieldError.due} />
  </Field>

  <Field label="Terms (optional)" error={fieldError.terms}>
    <textarea
      bind:value={terms}
      rows="3"
      maxlength={TERMS_MAX_LENGTH}
      placeholder="e.g. Pay me back after the next game"
      class="min-h-11 w-full rounded-control border bg-surface-2 px-3 py-2 text-base text-text focus-visible:border-felt {fieldError.terms ? 'border-red' : 'border-border'}"
    ></textarea>
  </Field>

  <p class="text-sm text-muted">You sign by offering. Your chips move only when they sign, and the terms can never change after that.</p>
  <ErrorText message={error} />
  <Button type="submit" disabled={sending} class="w-full">Send offer</Button>
</form>
