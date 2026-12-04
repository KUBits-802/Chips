<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { describeEvent, kindOptions, type AuditEventView } from "#lib/audit.ts";
  import { dayBangkok, type SeasonView } from "#lib/ledger.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { Avatar, Button, EmptyState, ErrorText, Input, LoadingState } from "#lib/ui/index.ts";

  let events = $state<AuditEventView[] | null>(null);
  let nextBefore = $state<number | null>(null);
  let error = $state<string | null>(null);
  let loadingMore = $state(false);

  let player = $state("");
  let kind = $state("");
  let season = $state("");
  let seasons = $state<SeasonView[]>([]);

  const query = (before?: number) => ({
    ...(player.trim() ? { player: player.trim() } : {}),
    ...(kind ? { kind } : {}),
    ...(season ? { season } : {}),
    ...(before !== undefined ? { before } : {}),
  });

  async function load(append = false) {
    error = null;
    const { data, error: failure } = await api.api.audit.get({
      query: query(append && nextBefore !== null ? nextBefore : undefined),
    });
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    const page = data as { events: AuditEventView[]; nextBefore: number | null };
    events = append && events ? [...events, ...page.events] : page.events;
    nextBefore = page.nextBefore;
  }

  function applyFilters(event?: SubmitEvent) {
    event?.preventDefault();
    events = null;
    void load();
  }

  async function more() {
    loadingMore = true;
    await load(true);
    loadingMore = false;
  }

  onMount(async () => {
    const { data } = await api.api.seasons.get();
    if (data) seasons = (data as { seasons: SeasonView[] }).seasons;
    await load();
  });

  const when = (iso: string) =>
    new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
</script>

<PageHeading title="Audit log" />

<form onsubmit={applyFilters} class="mb-4 grid grid-cols-2 gap-3">
  <label class="block">
    <span class="mb-1 block text-sm text-muted">Player</span>
    <Input bind:value={player} placeholder="Any" autocapitalize="none" />
  </label>
  <label class="block">
    <span class="mb-1 block text-sm text-muted">Action</span>
    <select
      bind:value={kind}
      onchange={() => applyFilters()}
      class="min-h-11 w-full rounded-control border border-border bg-surface-2 px-3 text-base text-text focus-visible:border-felt"
    >
      <option value="">Any</option>
      {#each kindOptions as option (option.value)}
        <option value={option.value}>{option.label}</option>
      {/each}
    </select>
  </label>
  <label class="col-span-2 block">
    <span class="mb-1 block text-sm text-muted">Season</span>
    <select
      bind:value={season}
      onchange={() => applyFilters()}
      class="min-h-11 w-full rounded-control border border-border bg-surface-2 px-3 text-base text-text focus-visible:border-felt"
    >
      <option value="">Any</option>
      {#each seasons as s (s.id)}
        <option value={s.id}>{s.status === "active" ? "Current season" : "Season"} from {dayBangkok(s.startedAt)}</option>
      {/each}
    </select>
  </label>
  <Button type="submit" variant="secondary" class="col-span-2">Filter</Button>
</form>

<ErrorText message={error} />
{#if !events && !error}
  <LoadingState rows={4} />
{:else if events && events.length === 0}
  <EmptyState message="No events match." />
{:else if events}
  <ul class="flex flex-col gap-3">
    {#each events as e (e.id)}
      <li class="flex gap-3 rounded-card border border-border bg-surface p-4">
        <Avatar name={e.actor?.username ?? "?"} size={32} />
        <div class="min-w-0 flex-1">
          <p class="break-words font-semibold">{describeEvent(e)}</p>
          {#if e.reason}
            <p class="mt-1 break-words text-sm"><span class="text-muted">Reason</span> {e.reason}</p>
          {/if}
          <p class="mt-1 text-sm text-muted">{when(e.at)}</p>
        </div>
      </li>
    {/each}
  </ul>
  {#if nextBefore !== null}
    <Button variant="secondary" class="mt-4 w-full" onclick={more} disabled={loadingMore}>Load older events</Button>
  {/if}
{/if}
