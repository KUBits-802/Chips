<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import ClaimCard from "#lib/daily/ClaimCard.svelte";
  import BalanceCard from "#lib/ledger/BalanceCard.svelte";
  import HistoryList from "#lib/ledger/HistoryList.svelte";
  import IncomingRequests from "#lib/requests/IncomingRequests.svelte";
  import type { HistoryEntry, SeasonView } from "#lib/ledger.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { EmptyState, ErrorText, LoadingState } from "#lib/ui/index.ts";

  let home = $state<{ balance: number | null; season: SeasonView | null } | null>(null);
  let recent = $state<HistoryEntry[]>([]);
  let error = $state<string | null>(null);

  async function loadRecent() {
    const page = await api.api.ledger.history.get({ query: { limit: 5 } });
    if (page.data) recent = (page.data as { entries: HistoryEntry[] }).entries;
  }

  onMount(() => {
    // Balance changes arrive live; on every change (and on reconnect, via hello) refresh the activity list.
    return onLive((event) => {
      if (event.type === "balance" && home && home.balance !== null) {
        home.balance = event.balance;
        void loadRecent();
      } else if (event.type === "hello" && home && home.balance !== null && event.balance !== null) {
        home.balance = event.balance;
        void loadRecent();
      }
    });
  });

  onMount(async () => {
    const { data, error: failure } = await api.api.ledger.balance.get();
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    home = data as { balance: number | null; season: SeasonView | null };
    if (home.balance !== null) {
      await loadRecent();
    }
  });
</script>

<PageHeading title="Home" />
<p class="mb-4 text-sm text-muted" data-testid="whoami">
  Signed in as {session.me?.username} ({session.me?.role})
</p>

<ErrorText message={error} />
{#if !home && !error}
  <LoadingState rows={2} />
{:else if home}
  {#if home.balance !== null}
    <BalanceCard balance={home.balance} season={home.season} />
    {#if !home.season}
      <p class="mt-3 text-sm text-muted">No season is running. Chips start flowing when an admin starts one.</p>
    {/if}

    <IncomingRequests onpaid={(balance) => home && (home.balance = balance)} />

    <div class="mt-4">
      <ClaimCard onclaimed={(balance) => home && (home.balance = balance)} />
    </div>

    <section class="mt-6" aria-labelledby="recent-heading">
      <div class="mb-3 flex items-baseline justify-between">
        <h2 id="recent-heading" class="text-sm font-semibold text-muted">Recent activity</h2>
        <a href="/history" class="flex min-h-11 items-center text-sm font-semibold text-text underline">All activity</a>
      </div>
      {#if recent.length === 0}
        <EmptyState message="No chip movements yet." />
      {:else}
        <HistoryList entries={recent} />
      {/if}
    </section>
  {:else}
    <EmptyState message={home.season ? "Admins hold no chips. A season is running." : "No season is running."} />
  {/if}
{/if}
