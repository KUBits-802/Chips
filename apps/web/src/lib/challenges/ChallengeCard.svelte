<script lang="ts">
  import { headline, isGold, statusLabel, windowText, type ChallengeView } from "#lib/challenges/status.ts";
  import { formatChips, cn } from "#lib/ui/index.ts";

  let { challenge }: { challenge: ChallengeView } = $props();

  /** The list shows a preview; a live race withholds its text until the server reveals it. */
  const preview = $derived(
    challenge.text === null
      ? "The text reveals when the race starts."
      : Array.from(challenge.text).slice(0, 80).join("") + (Array.from(challenge.text).length > 80 ? "…" : ""),
  );
</script>

<a
  href="/challenges/{challenge.id}"
  class="block rounded-card border bg-surface p-4 transition hover:bg-surface-2"
  class:border-gold={isGold(challenge)}
  data-testid="challenge-card"
>
  <div class="mb-1 flex items-center justify-between gap-2">
    <span
      class={cn(
        "rounded-full px-2 py-0.5 text-xs font-semibold",
        isGold(challenge) ? "bg-gold text-bg" : "border border-border text-muted",
      )}
      data-testid="challenge-status"
    >
      {statusLabel(challenge)}
    </span>
    <span class="text-sm text-muted">{challenge.entrants} {challenge.entrants === 1 ? "entrant" : "entrants"}</span>
  </div>

  <p class="break-words text-sm" class:text-muted={challenge.text === null} lang="th">{preview}</p>

  <div class="mt-2 flex items-center gap-3 text-sm">
    <span class="text-muted">Prize</span>
    <span class="text-gold">{formatChips(challenge.prize)}</span>
    <span class="text-muted">· fee</span>
    <span>{challenge.entryFee === 0 ? "free" : formatChips(challenge.entryFee)}</span>
    {#if challenge.pot > 0}
      <span class="text-muted">· pot</span>
      <span>{formatChips(challenge.pot)}</span>
    {/if}
  </div>

  <p class="mt-1 text-xs text-muted">{windowText(challenge)}</p>
  <p class="mt-1 text-sm" class:text-gold={isGold(challenge)}>{headline(challenge)}</p>
</a>
