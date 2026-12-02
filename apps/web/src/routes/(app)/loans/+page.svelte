<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { api } from "#lib/api.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import LoanRow from "#lib/loans/LoanRow.svelte";
  import OfferForm from "#lib/loans/OfferForm.svelte";
  import type { LoanView } from "#lib/loans/status.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { Amount, Button, EmptyState, ErrorText, LoadingState, Sheet, Tabs } from "#lib/ui/index.ts";

  const isPlayer = $derived(session.me?.role === "player");
  const me = $derived(session.me?.username);

  let mine = $state<{ lent: LoanView[]; borrowed: LoanView[] } | null>(null);
  let everyone = $state<LoanView[] | null>(null);
  let error = $state<string | null>(null);
  let offering = $state(false);
  let tab = $state("borrowed");

  async function load() {
    const [m, a] = await Promise.all([api.api.loans.mine.get(), api.api.loans.get({ query: { limit: 100 } })]);
    if (m.error || !m.data) {
      error = messageForFailure(m.error);
      return;
    }
    mine = m.data;
    if (a.data) everyone = a.data.loans;
    // An admin has no loans of their own: show everyone.
    if (!isPlayer) tab = "everyone";
  }

  onMount(() => {
    void load();
    // Offers, signatures, repayments and declines all arrive as loan.* notifications.
    return onLive((event) => {
      if (event.type === "notification" && event.notification.kind.startsWith("loan.")) void load();
    });
  });

  /** Chips still owed, over loans that are live (active or overdue). */
  const live = (list: LoanView[]) => list.filter((l) => l.status === "active").reduce((sum, l) => sum + l.remaining, 0);
  const owedToMe = $derived(mine ? live(mine.lent) : 0);
  const iOwe = $derived(mine ? live(mine.borrowed) : 0);
  const waiting = $derived(mine?.borrowed.filter((l) => l.status === "offered") ?? []);

  const tabs = $derived(
    isPlayer
      ? [
          { value: "borrowed", label: "Borrowed" },
          { value: "lent", label: "Lent" },
          { value: "everyone", label: "Everyone" },
        ]
      : [{ value: "everyone", label: "Everyone" }],
  );

  const listFor = (value: string): LoanView[] | null =>
    !mine ? null : value === "borrowed" ? mine.borrowed.filter((l) => l.status !== "offered") : value === "lent" ? mine.lent : everyone;
  const emptyFor = (value: string): string =>
    value === "borrowed" ? "You have not borrowed any chips." : value === "lent" ? "You have not offered any loans." : "No loans yet.";
</script>

<PageHeading title="Loans" />
<ErrorText message={error} />

{#if !mine && !error}
  <LoadingState rows={3} />
{:else if mine}
  {#if isPlayer}
    <div class="mb-4 grid grid-cols-2 gap-3" data-testid="loan-summary">
      <div class="rounded-card border border-border bg-surface p-4">
        <p class="text-sm text-muted">Owed to you</p>
        <Amount value={owedToMe} size="lg" />
      </div>
      <div class="rounded-card border border-border bg-surface p-4">
        <p class="text-sm text-muted">You owe</p>
        <Amount value={iOwe} size="lg" />
      </div>
    </div>

    <Button class="mb-6 w-full" onclick={() => (offering = true)}>Offer a loan</Button>

    {#if waiting.length > 0}
      <section class="mb-6" aria-labelledby="waiting-heading">
        <h2 id="waiting-heading" class="mb-3 text-sm font-semibold text-muted">Waiting for you to sign or decline</h2>
        <ul class="flex flex-col gap-3">
          {#each waiting as loan (loan.id)}<li><LoanRow {loan} {me} /></li>{/each}
        </ul>
      </section>
    {/if}
  {/if}

  <Tabs {tabs} bind:value={tab}>
    {#snippet panel(value)}
      {@const list = listFor(value)}
      {#if !list}
        <LoadingState rows={2} />
      {:else if list.length === 0}
        <EmptyState message={emptyFor(value)}>
          {#snippet action()}
            {#if isPlayer && value !== "borrowed"}<Button onclick={() => (offering = true)}>Offer a loan</Button>{/if}
          {/snippet}
        </EmptyState>
      {:else}
        <ul class="flex flex-col gap-3">
          {#each list as loan (loan.id)}<li><LoanRow {loan} {me} /></li>{/each}
        </ul>
      {/if}
    {/snippet}
  </Tabs>
{/if}

{#if isPlayer}
  <Sheet bind:open={offering} title="Offer a loan" description="The borrower reviews every term and signs by typing their username.">
    <OfferForm
      onoffered={(loan) => {
        offering = false;
        void goto(`/loans/${loan.id}`);
      }}
    />
  </Sheet>
{/if}
