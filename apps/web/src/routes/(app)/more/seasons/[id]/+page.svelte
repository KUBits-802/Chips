<script lang="ts">
  import { onMount } from "svelte";
  import { ArrowLeft } from "@lucide/svelte";
  import { page } from "$app/state";
  import { api } from "#lib/api.ts";
  import { dayBangkok, type SeasonView } from "#lib/ledger.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { Amount, Avatar, EmptyState, ErrorText, LoadingState } from "#lib/ui/index.ts";

  type Standing = { rank: number; playerId: string; username: string; finalBalance: number };

  const id = $derived(page.params.id ?? "");
  let archive = $state<{ season: SeasonView; standings: Standing[] } | null>(null);
  let missing = $state(false);
  let error = $state<string | null>(null);

  onMount(async () => {
    const { data, error: failure } = await api.api.seasons({ id }).standings.get();
    if (failure || !data) {
      if (failure?.status === 404) missing = true;
      else error = messageForFailure(failure);
      return;
    }
    archive = data;
  });
</script>

<a href="/more/seasons" class="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted hover:text-text">
  <ArrowLeft size={16} /> Seasons
</a>
<PageHeading title="Final standings" />
<ErrorText message={error} />
{#if missing}
  <EmptyState message="That season does not exist." />
{:else if !archive && !error}
  <LoadingState rows={4} />
{:else if archive}
  <p class="mb-4 text-sm text-muted">
    {dayBangkok(archive.season.startedAt)}{archive.season.endedAt ? ` to ${dayBangkok(archive.season.endedAt)}` : ", still running"}
  </p>
  {#if archive.season.status === "active"}
    <EmptyState message="This season is still running. Standings are saved when it ends." />
  {:else if archive.standings.length === 0}
    <EmptyState message="No players were in this season." />
  {:else}
    <ol class="flex flex-col gap-2">
      {#each archive.standings as s (s.playerId)}
        <li
          class="flex min-h-14 items-center gap-3 rounded-card border bg-surface px-4 py-2 {s.rank === 1 ? 'border-gold' : 'border-border'}"
          aria-current={s.username === session.me?.username ? "true" : undefined}
        >
          <span class="w-7 shrink-0 text-center font-display text-2xl tabular {s.rank === 1 ? 'text-gold' : 'text-muted'}">{s.rank}</span>
          <Avatar name={s.username} size={36} />
          <span class="min-w-0 flex-1 truncate font-semibold">
            {s.username}{#if s.username === session.me?.username}<span class="ml-2 text-xs font-normal text-muted">you</span>{/if}
          </span>
          <Amount value={s.finalBalance} class={s.rank === 1 ? "text-gold" : ""} />
        </li>
      {/each}
    </ol>
  {/if}
{/if}
