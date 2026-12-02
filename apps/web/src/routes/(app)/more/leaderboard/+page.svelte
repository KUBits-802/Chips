<script lang="ts">
  import { Crown } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { Amount, Avatar, EmptyState, ErrorText, LoadingState, Tabs, formatChips } from "#lib/ui/index.ts";

  /** One ranked row of any board. `score` is the board's sort key: Balance, net winnings, wins or the longest Streak. */
  type Row = { readonly rank: number; readonly playerId: string; readonly username: string; readonly score: number };
  type TagBoard = { readonly key: string; readonly label: string; readonly players: readonly Row[] };

  let balance = $state<readonly Row[] | null>(null);
  let overall = $state<readonly Row[] | null>(null);
  let tags = $state<readonly TagBoard[] | null>(null);
  let wins = $state<readonly Row[] | null>(null);
  let streaks = $state<readonly Row[] | null>(null);
  let error = $state<string | null>(null);
  let tab = $state("balance");
  /** The Game tag board on show; null is the overall board. */
  let gameTag = $state<string | null>(null);

  const tabs = [
    { value: "balance", label: "Balance" },
    { value: "game", label: "Game winnings" },
    { value: "wins", label: "Challenge wins" },
    { value: "streaks", label: "Streak" },
  ];

  async function loadBalance() {
    const { data, error: failure } = await api.api.leaderboard.balance.get();
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    balance = data.entries;
  }

  async function loadGame() {
    const { data, error: failure } = await api.api.leaderboard.game.get();
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    overall = data.overall;
    tags = data.tags;
  }

  async function loadWins() {
    const { data, error: failure } = await api.api.leaderboard.challenges.get();
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    wins = data.entries;
  }

  async function loadStreaks() {
    const { data, error: failure } = await api.api.leaderboard.streaks.get();
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    streaks = data.entries;
  }

  onMount(() => {
    void loadBalance();
    void loadGame();
    void loadWins();
    void loadStreaks();
    // Chips moved (mine or anyone's via my own events) or a Challenge settled: refresh the touched boards.
    return onLive((event) => {
      if (event.type === "balance") void loadBalance();
      if (event.type === "notification" && event.notification.kind.startsWith("challenge.")) void loadWins();
    });
  });

  const pill = (active: boolean): string =>
    active
      ? "min-h-11 shrink-0 rounded-full border border-felt bg-felt px-3 text-sm font-semibold text-text"
      : "min-h-11 shrink-0 rounded-full border border-border bg-surface px-3 text-sm font-semibold text-muted hover:bg-surface-2";
</script>

<PageHeading title="Leaderboard" />
<ErrorText message={error} />

{#snippet rows(list: readonly Row[] | null, empty: string, mode: "amount" | "signed" | "count")}
  {#if !list}
    <LoadingState rows={3} />
  {:else if list.length === 0}
    <EmptyState message={empty} />
  {:else}
    <ol class="flex flex-col gap-2">
      {#each list as r (r.playerId)}
        <li class="flex items-center gap-3 rounded-card border border-border bg-surface px-4 py-3">
          <span
            class="flex w-9 shrink-0 items-center justify-center gap-0.5 font-display text-xl {r.rank === 1
              ? 'text-gold'
              : 'text-muted'}"
          >
            {#if r.rank === 1}<Crown size={14} aria-hidden="true" />{/if}
            {r.rank}
          </span>
          <Avatar name={r.username} size={32} />
          <span class="min-w-0 flex-1 truncate font-semibold">{r.username}</span>
          {#if mode === "amount"}
            <Amount value={r.score} size="sm" />
          {:else if mode === "signed"}
            <Amount value={r.score} signed size="sm" />
          {:else}
            <span class="tabular">{formatChips(r.score)}</span>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}
{/snippet}

{#if balance === null && overall === null && !error}
  <LoadingState rows={5} />
{:else}
  <Tabs {tabs} bind:value={tab}>
    {#snippet panel(value)}
      {#if value === "game"}
        <p class="mb-3 text-sm text-muted">Chips received − sent in game transfers this season.</p>
        <div class="mb-4 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Game tag">
          <button class={pill(gameTag === null)} onclick={() => (gameTag = null)}>All games</button>
          {#each tags ?? [] as t (t.key)}
            <button class={pill(gameTag === t.key)} onclick={() => (gameTag = t.key)}>{t.label}</button>
          {/each}
        </div>
        {@render rows(
          gameTag === null ? overall : (tags?.find((t) => t.key === gameTag)?.players ?? []),
          "No games settled this season yet.",
          "signed",
        )}
      {:else if value === "wins"}
        {@render rows(wins, "No challenge wins yet.", "count")}
      {:else if value === "streaks"}
        {@render rows(streaks, "No daily reward claims yet.", "count")}
      {:else}
        {@render rows(balance, "No players yet.", "amount")}
      {/if}
    {/snippet}
  </Tabs>
{/if}
