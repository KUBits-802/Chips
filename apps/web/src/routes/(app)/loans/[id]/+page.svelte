<script lang="ts">
  import { onMount } from "svelte";
  import { ArrowLeft, Check } from "@lucide/svelte";
  import { page } from "$app/state";
  import { api } from "#lib/api.ts";
  import { whenBangkok } from "#lib/ledger.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import { celebrateRepaid } from "#lib/loans/celebrate.ts";
  import StatusBadge from "#lib/loans/StatusBadge.svelte";
  import { dueText, roleIn, type LoanDetail } from "#lib/loans/status.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { Amount, Avatar, Button, EmptyState, ErrorText, Field, Input, LoadingState, toast } from "#lib/ui/index.ts";

  const id = $derived(page.params.id ?? "");
  const me = $derived(session.me?.username);

  let loan = $state<LoanDetail | null>(null);
  let missing = $state(false);
  let error = $state<string | null>(null);
  let typed = $state("");
  let amount = $state("");
  let busy = $state(false);

  const role = $derived(loan ? roleIn(loan, me) : "bystander");
  const canAct = $derived(session.me?.role === "player" && session.me.status === "active");
  const signed = $derived(loan !== null && typed.trim() === loan.borrower);

  async function load() {
    const { data, error: failure } = await api.api.loans({ id }).get();
    if (failure || !data) {
      if (failure?.status === 404) missing = true;
      else error = messageForFailure(failure);
      return;
    }
    loan = data;
  }

  onMount(() => {
    void load();
    return onLive((event) => {
      if (event.type === "notification" && event.notification.kind.startsWith("loan.")) void load();
    });
  });

  /** Run a loan action; on success replace the loan, on failure show the server's domain message. */
  async function run<T extends { data: unknown; error: { value?: unknown } | null }>(call: () => Promise<T>): Promise<T["data"] | null> {
    error = null;
    busy = true;
    const result = await call();
    busy = false;
    if (result.error || !result.data) {
      error = messageForFailure(result.error);
      return null;
    }
    return result.data;
  }

  async function sign(event: SubmitEvent) {
    event.preventDefault();
    const done = await run(() => api.api.loans({ id }).sign.post({ username: typed }));
    if (!done) return;
    loan = done;
    typed = "";
    toast(`You signed. ${done.principal.toLocaleString("en-US")} chips are yours.`, { description: `Repay ${done.totalOwed.toLocaleString("en-US")} to ${done.lender}.` });
  }

  async function decline() {
    const done = await run(() => api.api.loans({ id }).decline.post());
    if (!done) return;
    loan = done;
    toast("Offer declined");
  }

  async function cancel() {
    const done = await run(() => api.api.loans({ id }).cancel.post());
    if (!done) return;
    loan = done;
    toast("Offer cancelled");
  }

  async function repay(chips?: number) {
    const typedAmount = amount.trim();
    const value = chips ?? (/^\d+$/.test(typedAmount) ? Number(typedAmount) : Number.NaN);
    const done = await run(() => api.api.loans({ id }).repay.post({ amount: value }));
    if (!done) return;
    loan = done.loan;
    amount = "";
    if (done.completed) celebrateRepaid({ lender: done.loan.lender, totalOwed: done.loan.totalOwed });
    else toast(`Paid ${done.amount.toLocaleString("en-US")} chips`, { description: `${done.loan.remaining.toLocaleString("en-US")} still to pay.` });
  }
</script>

<a href="/loans" class="mb-3 inline-flex min-h-11 items-center gap-1 text-sm text-muted hover:text-text">
  <ArrowLeft size={16} /> Loans
</a>
<PageHeading title="Loan contract" />

{#if missing}
  <EmptyState message="That contract does not exist." />
{:else if !loan}
  <ErrorText message={error} />
  {#if !error}<LoadingState rows={3} />{/if}
{:else}
  <article class="flex flex-col gap-4" data-testid="contract">
    <section class="rounded-card border bg-surface p-4 {loan.overdue ? 'border-red' : 'border-border'}">
      <div class="flex items-center justify-between gap-3">
        <StatusBadge status={loan.displayStatus} />
        <span class="text-sm text-muted {loan.overdue ? '!text-red' : ''}" data-testid="due">{dueText(loan)}</span>
      </div>
      {#if loan.overdue}
        <p class="mt-2 text-sm text-red" role="status">Overdue: past the due date with {loan.remaining.toLocaleString("en-US")} chips unpaid. This is public.</p>
      {/if}

      <div class="mt-4 flex items-center gap-3">
        <Avatar name={loan.lender} />
        <p class="min-w-0 flex-1 break-words">
          <span class="font-semibold">{loan.lender}</span> lends to
          <span class="font-semibold">{loan.borrower}</span>
        </p>
      </div>

      <dl class="mt-4 grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-2">
        <dt class="text-muted">Principal</dt>
        <dd><Amount value={loan.principal} /></dd>
        <dt class="text-muted">Interest ({loan.interestPercent}%, flat)</dt>
        <dd><Amount value={loan.interest} /></dd>
        <dt class="border-t border-border pt-2 font-semibold">Total owed</dt>
        <dd class="border-t border-border pt-2" data-testid="total-owed"><Amount value={loan.totalOwed} size="lg" /></dd>
        {#if loan.status === "active" || loan.status === "repaid" || loan.status === "written_off"}
          <dt class="text-muted">Repaid</dt>
          <dd data-testid="repaid"><Amount value={loan.repaid} /></dd>
          <dt class="font-semibold">Remaining</dt>
          <dd data-testid="remaining"><Amount value={loan.remaining} size="lg" /></dd>
        {/if}
      </dl>
      <p class="mt-3 text-xs text-muted">Interest is added once and rounded up to a whole chip. It never grows.</p>
    </section>

    <section class="rounded-card border border-border bg-surface p-4" aria-labelledby="terms-heading">
      <h2 id="terms-heading" class="mb-2 text-sm font-semibold text-muted">Terms</h2>
      {#if loan.terms}
        <p class="break-words whitespace-pre-wrap" data-testid="terms">{loan.terms}</p>
      {:else}
        <p class="text-muted">No extra terms.</p>
      {/if}
    </section>

    <section class="rounded-card border border-border bg-surface p-4" aria-labelledby="sign-heading">
      <h2 id="sign-heading" class="mb-2 text-sm font-semibold text-muted">Signatures</h2>
      <ul class="flex flex-col gap-2 text-sm">
        <li class="flex items-center gap-2" data-testid="lender-signature">
          <Check size={16} class="shrink-0" />
          <span><span class="font-semibold">{loan.lender}</span> signed by offering, {whenBangkok(loan.lenderSignedAt)}</span>
        </li>
        <li class="flex items-center gap-2" data-testid="borrower-signature">
          {#if loan.borrowerSignedAt}
            <Check size={16} class="shrink-0" />
            <span><span class="font-semibold">{loan.borrower}</span> signed, {whenBangkok(loan.borrowerSignedAt)}</span>
          {:else}
            <span class="size-4 shrink-0 rounded-full border border-border"></span>
            <span class="text-muted">
              {loan.status === "offered" ? `Waiting for ${loan.borrower} to sign` : `${loan.borrower} never signed`}
            </span>
          {/if}
        </li>
      </ul>
      {#if loan.status === "active" || loan.status === "repaid" || loan.status === "written_off"}
        <p class="mt-3 text-xs text-muted">The terms are frozen: nobody can change them now.</p>
      {/if}
    </section>

    {#if canAct && loan.status === "offered" && role === "borrower"}
      <section class="rounded-card border border-felt bg-surface p-4" aria-labelledby="accept-heading">
        <h2 id="accept-heading" class="mb-1 font-display text-2xl tracking-wide">Sign this contract</h2>
        <p class="mb-3 text-sm text-muted">
          You get <span class="tabular text-text">{loan.principal.toLocaleString("en-US")}</span> chips now and owe
          <span class="tabular text-text">{loan.totalOwed.toLocaleString("en-US")}</span> back. Type your username
          <span class="font-semibold text-text">{loan.borrower}</span> to sign.
        </p>
        <form onsubmit={sign} class="flex flex-col gap-3" data-testid="sign-form">
          <Field label="Your username">
            <Input bind:value={typed} autocomplete="off" autocapitalize="none" spellcheck={false} />
          </Field>
          <ErrorText message={error} />
          <Button type="submit" disabled={busy || !signed} class="w-full">Sign and receive {loan.principal.toLocaleString("en-US")} chips</Button>
          <Button type="button" variant="secondary" disabled={busy} class="w-full" onclick={decline}>Decline</Button>
        </form>
      </section>
    {:else if canAct && loan.status === "offered" && role === "lender"}
      <section class="rounded-card border border-border bg-surface p-4">
        <p class="mb-3 text-sm text-muted">Your chips move only when {loan.borrower} signs. You can withdraw until then.</p>
        <ErrorText message={error} />
        <Button variant="secondary" disabled={busy} class="w-full" onclick={cancel}>Cancel offer</Button>
      </section>
    {:else if canAct && loan.status === "active" && role === "borrower"}
      <section class="rounded-card border border-border bg-surface p-4" aria-labelledby="repay-heading">
        <h2 id="repay-heading" class="mb-3 text-sm font-semibold text-muted">Repay</h2>
        <form onsubmit={(e) => { e.preventDefault(); void repay(); }} class="flex flex-col gap-3" data-testid="repay-form">
          <Field label="Amount">
            <Input bind:value={amount} inputmode="numeric" placeholder="0" class="tabular" autocomplete="off" />
          </Field>
          <ErrorText message={error} />
          <Button type="submit" disabled={busy} class="w-full">Repay</Button>
          <Button type="button" variant="secondary" disabled={busy} class="w-full" onclick={() => repay(loan?.remaining)}>
            Pay all {loan.remaining.toLocaleString("en-US")} remaining
          </Button>
        </form>
      </section>
    {:else}
      <ErrorText message={error} />
    {/if}

    <section aria-labelledby="history-heading">
      <h2 id="history-heading" class="mb-3 text-sm font-semibold text-muted">Repayment activity</h2>
      {#if loan.repayments.length === 0}
        <p class="rounded-card border border-border bg-surface p-4 text-muted">No repayments yet.</p>
      {:else}
        <ul class="flex flex-col gap-2">
          {#each loan.repayments as r (r.id)}
            <li class="flex items-center justify-between rounded-card border border-border bg-surface p-4" data-testid="repayment">
              <span class="text-sm text-muted">{whenBangkok(r.at)}</span>
              <Amount value={r.amount} />
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </article>
{/if}
