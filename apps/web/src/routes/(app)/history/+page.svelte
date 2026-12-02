<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import HistoryList from "#lib/ledger/HistoryList.svelte";
  import type { HistoryEntry } from "#lib/ledger.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { Button, EmptyState, ErrorText, LoadingState } from "#lib/ui/index.ts";

  let entries = $state<HistoryEntry[] | null>(null);
  let nextBefore = $state<number | null>(null);
  let error = $state<string | null>(null);
  let loadingMore = $state(false);

  async function load(append = false) {
    error = null;
    const { data, error: failure } = await api.api.ledger.history.get({
      query: { limit: 30, ...(append && nextBefore !== null ? { before: nextBefore } : {}) },
    });
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    const page = data as { entries: HistoryEntry[]; nextBefore: number | null };
    entries = append && entries ? [...entries, ...page.entries] : page.entries;
    nextBefore = page.nextBefore;
  }

  async function more() {
    loadingMore = true;
    await load(true);
    loadingMore = false;
  }

  onMount(() => load());
</script>

<PageHeading title="Activity" />
<ErrorText message={error} />
{#if !entries && !error}
  <LoadingState rows={4} />
{:else if entries && entries.length === 0}
  <EmptyState message="No chip movements yet." />
{:else if entries}
  <HistoryList {entries} />
  {#if nextBefore !== null}
    <Button variant="secondary" class="mt-4 w-full" onclick={more} disabled={loadingMore}>Load older entries</Button>
  {/if}
{/if}
