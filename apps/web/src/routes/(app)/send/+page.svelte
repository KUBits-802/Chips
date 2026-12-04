<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import MyRequests from "#lib/requests/MyRequests.svelte";
  import SendForm from "#lib/send/SendForm.svelte";
  import TipFeed, { type Tip } from "#lib/send/TipFeed.svelte";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { Button, EmptyState, ErrorText, LoadingState } from "#lib/ui/index.ts";

  let balance = $state<number | null>(null);
  let seasonRunning = $state(true);
  let tips = $state<Tip[] | null>(null);
  let nextBefore = $state<number | null>(null);
  let error = $state<string | null>(null);
  let requestsRefresh = $state(0);

  async function loadTips(append = false) {
    const { data, error: failure } = await api.api.tips.get({
      query: { limit: 20, ...(append && nextBefore !== null ? { before: nextBefore } : {}) },
    });
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    tips = append && tips ? [...tips, ...data.tips] : data.tips;
    nextBefore = data.nextBefore;
  }

  onMount(() =>
    onLive((event) => {
      if (event.type === "balance" || (event.type === "hello" && event.balance !== null)) balance = event.balance;
      if (event.type === "feed") void loadTips();
    }),
  );

  onMount(async () => {
    const mine = await api.api.ledger.balance.get();
    if (mine.data) {
      balance = mine.data.balance;
      seasonRunning = mine.data.season !== null;
    }
    await loadTips();
  });
</script>

<PageHeading title="Send" />
<ErrorText message={error} />

{#if session.me?.role === "player"}
  {#if balance === null}
    <LoadingState rows={1} />
  {:else if !seasonRunning}
    <EmptyState message="No season is running. Chips start flowing when an admin starts one." />
  {:else}
    <SendForm
      {balance}
      onsent={async (newBalance) => {
        balance = newBalance;
        await loadTips();
      }}
      onrequested={() => requestsRefresh++}
    />
    <MyRequests refresh={requestsRefresh} />
  {/if}
{/if}

<section class="mt-8" aria-labelledby="tips-heading">
  <h2 id="tips-heading" class="mb-3 text-sm font-semibold text-muted">Tip feed</h2>
  {#if !tips && !error}
    <LoadingState rows={3} />
  {:else if tips && tips.length === 0}
    <EmptyState message="No tips yet. Be the first." />
  {:else if tips}
    <TipFeed {tips} />
    {#if nextBefore !== null}
      <Button variant="secondary" class="mt-4 w-full" onclick={() => loadTips(true)}>Load older tips</Button>
    {/if}
  {/if}
</section>
