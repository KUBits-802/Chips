<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { dayBangkok, type SeasonView } from "#lib/ledger.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { Amount, Button, Dialog, EmptyState, ErrorText, Field, Input, LoadingState, toast } from "#lib/ui/index.ts";

  let seasons = $state<SeasonView[] | null>(null);
  let loadError = $state<string | null>(null);

  let open = $state(false);
  let reason = $state("");
  let startingBalance = $state("1000");
  let error = $state<string | null>(null);
  let busy = $state(false);

  const active = $derived(seasons?.find((s) => s.status === "active") ?? null);

  async function load() {
    const { data, error: failure } = await api.api.seasons.get();
    if (failure || !data) loadError = messageForFailure(failure);
    else seasons = (data as { seasons: SeasonView[] }).seasons;
  }
  onMount(load);

  async function start(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = null;
    const amount = startingBalance.trim() === "" ? undefined : Number(startingBalance);
    const { error: failure } = await api.api.admin.seasons.start.post({
      reason,
      ...(amount !== undefined ? { startingBalance: amount } : {}),
    });
    busy = false;
    if (failure) {
      error = messageForFailure(failure);
      if (failure.status === 409) await load();
      return;
    }
    open = false;
    toast("Season started");
    reason = "";
    await load();
  }
</script>

<PageHeading title="Seasons" />
<ErrorText message={loadError} />
{#if !seasons && !loadError}
  <LoadingState rows={2} />
{:else if seasons}
  {#if session.me?.role === "admin" && !active}
    <Button class="mb-4 w-full" onclick={() => (open = true)}>Start a season</Button>
  {/if}
  {#if seasons.length === 0}
    <EmptyState message="No season has started yet." />
  {:else}
    <ul class="flex flex-col gap-3">
      {#each seasons as s (s.id)}
        <li class="rounded-card border border-border bg-surface p-4">
          <p class="font-semibold">{s.status === "active" ? "Current season" : "Past season"}</p>
          <p class="mt-1 text-sm text-muted">
            Started {dayBangkok(s.startedAt)}{s.endedAt ? `, ended ${dayBangkok(s.endedAt)}` : ""}
          </p>
          <p class="mt-2 flex items-center gap-2 text-sm text-muted">
            <span>Starting balance</span>
            <Amount value={s.startingBalance} size="sm" class="text-text" />
          </p>
        </li>
      {/each}
    </ul>
  {/if}
{/if}

<Dialog bind:open title="Start a season" description="Every active player receives the starting balance. The reason goes in the public audit log.">
  <form onsubmit={start} class="flex flex-col gap-4">
    <Field label="Starting balance">
      <Input bind:value={startingBalance} inputmode="numeric" />
    </Field>
    <Field label="Reason">
      <Input bind:value={reason} invalid={!!error} />
    </Field>
    <ErrorText message={error} />
    <Button type="submit" disabled={busy}>Start season</Button>
  </form>
</Dialog>
