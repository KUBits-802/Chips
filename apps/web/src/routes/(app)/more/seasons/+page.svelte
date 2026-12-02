<script lang="ts">
  import { onMount } from "svelte";
  import { ChevronRight } from "@lucide/svelte";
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

  let endOpen = $state(false);
  let endReason = $state("");
  let endError = $state<string | null>(null);

  const active = $derived(seasons?.find((s) => s.status === "active") ?? null);

  async function load() {
    const { data, error: failure } = await api.api.seasons.get();
    if (failure || !data) loadError = messageForFailure(failure);
    else seasons = (data as { seasons: SeasonView[] }).seasons;
  }
  onMount(load);

  async function end(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    endError = null;
    const { data, error: failure } = await api.api.admin.seasons.end.post({ reason: endReason });
    busy = false;
    if (failure || !data) {
      endError = messageForFailure(failure);
      if (failure?.status === 409) await load();
      return;
    }
    endOpen = false;
    endReason = "";
    toast(`Season ended. ${data.burned.chips.toLocaleString("en-US")} chips burned.`);
    await load();
  }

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
  {:else if session.me?.role === "admin" && active}
    <Button variant="destructive" class="mb-4 w-full" onclick={() => (endOpen = true)}>End season</Button>
  {/if}
  {#if seasons.length === 0}
    <EmptyState message="No season has started yet." />
  {:else}
    <ul class="flex flex-col gap-3">
      {#each seasons as s (s.id)}
        <li>
          {#if s.status === "ended"}
            <a href="/more/seasons/{s.id}" class="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-4 hover:bg-surface-2">
              {@render card(s)}
              <ChevronRight size={20} class="shrink-0 text-muted" />
            </a>
          {:else}
            <div class="rounded-card border border-border bg-surface p-4">{@render card(s)}</div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
{/if}

{#snippet card(s: SeasonView)}
  <div class="min-w-0 flex-1">
    <p class="font-semibold">{s.status === "active" ? "Current season" : "Past season"}</p>
    <p class="mt-1 text-sm text-muted">
            Started {dayBangkok(s.startedAt)}{s.endedAt ? `, ended ${dayBangkok(s.endedAt)}` : ""}
          </p>
    <p class="mt-2 flex items-center gap-2 text-sm text-muted">
            <span>Starting balance</span>
            <Amount value={s.startingBalance} size="sm" class="text-text" />
          </p>
    {#if s.status === "ended"}<p class="mt-2 text-sm font-semibold text-text underline">View final standings</p>{/if}
  </div>
{/snippet}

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

<Dialog
  bind:open={endOpen}
  title="End the season?"
  description="Every balance is burned to 0, open loans are written off, pending requests are cancelled and the final standings are saved. This cannot be undone. Streaks are kept."
>
  <form onsubmit={end} class="flex flex-col gap-4">
    <Field label="Reason">
      <Input bind:value={endReason} invalid={!!endError} oninput={() => (endError = null)} />
    </Field>
    <ErrorText message={endError} />
    <Button type="submit" variant="destructive" disabled={busy}>End season for everyone</Button>
  </form>
</Dialog>
