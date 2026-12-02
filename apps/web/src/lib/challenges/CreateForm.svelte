<script lang="ts">
  import { api } from "#lib/api.ts";
  import type { ChallengeView } from "#lib/challenges/status.ts";
  import { toIso } from "#lib/challenges/status.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Button, ErrorText, Field, Input, toast } from "#lib/ui/index.ts";
  import { cn } from "#lib/ui/cn.ts";

  /** The admin's create form. Window times are local inputs; the server stores UTC and validates the order. */
  let { oncreated }: { oncreated: (challenge: ChallengeView) => void } = $props();

  let text = $state("");
  let prize = $state("");
  let entryFee = $state("0");
  let opensAt = $state("");
  let closesAt = $state("");
  let mode = $state<"async" | "race">("async");
  let timeLimitSeconds = $state("60");
  let error = $state<string | null>(null);
  let busy = $state(false);

  const isRace = $derived(mode === "race");

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    busy = true;
    const { data, error: failure } = await api.api.admin.challenges.post({
      text,
      prize: /^\d+$/.test(prize.trim()) ? Number(prize.trim()) : prize.trim(),
      entryFee: /^\d+$/.test(entryFee.trim()) ? Number(entryFee.trim()) : entryFee.trim(),
      opensAt: toIso(opensAt),
      closesAt: toIso(closesAt),
      mode,
      ...(isRace ? { timeLimitMs: /^\d+$/.test(timeLimitSeconds.trim()) ? Number(timeLimitSeconds.trim()) * 1000 : timeLimitSeconds.trim() } : {}),
    });
    busy = false;
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    toast(isRace ? "Live race created" : "Challenge created", {
      description: isRace ? "Racers join the lobby; start the race when everyone is ready." : "Players see it under Open.",
    });
    oncreated(data);
  }
</script>

<form class="flex flex-col gap-4" onsubmit={submit} data-testid="create-form">
  <div class="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Challenge format">
    <button
      type="button"
      role="radio"
      aria-checked={!isRace}
      class={cn("rounded-control border p-3 text-left text-sm", !isRace ? "border-felt bg-surface-2" : "border-border bg-surface text-muted")}
      onclick={() => (mode = "async")}
      data-testid="mode-async"
    >
      <span class="block font-semibold {!isRace ? 'text-text' : ''}">Open window</span>
      <span class="mt-0.5 block text-xs">Each player types once, whenever they like.</span>
    </button>
    <button
      type="button"
      role="radio"
      aria-checked={isRace}
      class={cn("rounded-control border p-3 text-left text-sm", isRace ? "border-felt bg-surface-2" : "border-border bg-surface text-muted")}
      onclick={() => (mode = "race")}
      data-testid="mode-race"
    >
      <span class="block font-semibold {isRace ? 'text-text' : ''}">Live race</span>
      <span class="mt-0.5 block text-xs">Everyone types at the same moment; first accurate finish wins.</span>
    </button>
  </div>

  <Field label="The text to type" error={error}>
    <textarea
      bind:value={text}
      rows={4}
      lang="th"
      placeholder="Paste or type the text players must type"
      class="w-full rounded-control border border-border bg-surface-2 p-3 text-base text-text focus-visible:border-felt"
      data-testid="create-text"
    ></textarea>
  </Field>
  <div class="grid grid-cols-2 gap-3">
    <Field label="Prize (from Mint)">
      <Input bind:value={prize} inputmode="numeric" placeholder="100" required data-testid="create-prize" />
    </Field>
    <Field label="Entry fee (0 = free)">
      <Input bind:value={entryFee} inputmode="numeric" placeholder="0" data-testid="create-fee" />
    </Field>
  </div>
  {#if isRace}
    <Field label="Time limit once the race starts (seconds, 5–600)">
      <Input bind:value={timeLimitSeconds} inputmode="numeric" placeholder="60" required data-testid="create-limit" />
    </Field>
    <p class="text-xs text-muted">The lobby window below is when players may join. You start the race yourself.</p>
  {/if}
  <div class="grid grid-cols-2 gap-3">
    <Field label={isRace ? "Lobby opens" : "Opens"}>
      <Input bind:value={opensAt} type="datetime-local" required data-testid="create-opens" />
    </Field>
    <Field label={isRace ? "Lobby closes" : "Closes"}>
      <Input bind:value={closesAt} type="datetime-local" required data-testid="create-closes" />
    </Field>
  </div>
  <Button type="submit" disabled={busy}>{isRace ? "Create race" : "Create challenge"}</Button>
</form>
