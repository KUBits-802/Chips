<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Amount, Button, ErrorText, Skeleton } from "#lib/ui/index.ts";
  import { celebrateClaim } from "./celebrate.ts";
  import type { DailyStatus } from "./types.ts";

  /** The Daily reward card on Home. `onclaimed` gets the new Balance so the balance card can update. */
  let { onclaimed }: { onclaimed?: (balance: number) => void } = $props();

  let status = $state<DailyStatus | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);

  onMount(async () => {
    const { data, error: failure } = await api.api["daily-reward"].get();
    if (failure || !data) error = messageForFailure(failure);
    else status = data.status as DailyStatus | null;
  });

  async function claim() {
    busy = true;
    error = null;
    const { data, error: failure } = await api.api["daily-reward"].claim.post();
    busy = false;
    if (failure || !data) {
      error = messageForFailure(failure);
      // Another tab or device may have claimed already: refresh what the card shows.
      if (failure?.status === 409) {
        const fresh = await api.api["daily-reward"].get();
        if (fresh.data) status = fresh.data.status as DailyStatus | null;
      }
      return;
    }
    status = data.status as DailyStatus;
    celebrateClaim({ amount: data.amount, streak: data.status.streak });
    onclaimed?.(data.balance);
  }
</script>

<section class="rounded-card border border-border bg-surface p-4" aria-labelledby="daily-heading" data-testid="daily-card">
  <div class="flex items-baseline justify-between">
    <h2 id="daily-heading" class="text-sm font-semibold text-muted">Daily reward</h2>
    {#if status}
      <p class="text-sm text-muted" data-testid="daily-streak">
        {status.streak === 0 ? "No streak yet" : `${status.streak}-day streak`}
      </p>
    {/if}
  </div>

  {#if !status && !error}
    <Skeleton class="mt-3 h-11 w-full" />
  {:else if status}
    <p class="mt-2 flex items-center gap-2 text-sm text-muted">
      <span>{status.claimedToday ? "Tomorrow" : "Today"}, day {status.nextStreakDay}</span>
      <Amount value={status.nextAmount} size="md" class="font-semibold text-text" />
    </p>
    {#if status.claimedToday}
      <p class="mt-3 flex min-h-11 items-center text-sm font-semibold" data-testid="daily-done">
        Claimed today. Come back after midnight (Bangkok) to keep your streak.
      </p>
    {:else}
      <Button class="mt-3 w-full" onclick={claim} disabled={busy}>Claim {status.nextAmount} chips</Button>
    {/if}
  {/if}
  <ErrorText message={error} />
</section>
