<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { api } from "#lib/api.ts";
  import type { ChallengeView } from "#lib/challenges/status.ts";
  import ChallengeCard from "#lib/challenges/ChallengeCard.svelte";
  import CreateForm from "#lib/challenges/CreateForm.svelte";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { onLive } from "#lib/live/live.svelte.ts";
  import { session } from "#lib/session.svelte.ts";
  import { Button, EmptyState, ErrorText, LoadingState, Sheet, Tabs } from "#lib/ui/index.ts";

  const isAdmin = $derived(session.me?.role === "admin");

  let challenges = $state<ChallengeView[] | null>(null);
  let error = $state<string | null>(null);
  let creating = $state(false);
  let tab = $state("open");

  async function load() {
    const { data, error: failure } = await api.api.challenges.get();
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    challenges = data.challenges;
  }

  onMount(() => {
    void load();
    // Results, cancellations and race starts arrive as challenge.* / race.* notifications.
    return onLive((event) => {
      if (event.type === "notification" && (event.notification.kind.startsWith("challenge.") || event.notification.kind.startsWith("race."))) void load();
    });
  });

  // Races stay listed while they run; only settled and cancelled challenges are history.
  const open = $derived(challenges?.filter((c) => c.status === "open" || c.status === "running") ?? []);
  const past = $derived(challenges?.filter((c) => c.status === "settled" || c.status === "cancelled") ?? []);

  const tabs = [
    { value: "open", label: "Open" },
    { value: "past", label: "Past" },
  ];
  const listFor = (value: string): ChallengeView[] | null => (challenges === null ? null : value === "open" ? open : past);
  const emptyFor = (value: string): string =>
    value === "open" ? "No challenge is open right now." : "No past challenges yet.";
</script>

<PageHeading title="Challenges" />
<div class="mb-4 flex items-center justify-between gap-3">
  <p class="text-sm text-muted">Type a text, beat the others on WPM × accuracy.</p>
  {#if isAdmin}
    <Button onclick={() => (creating = true)} data-testid="new-challenge">New challenge</Button>
  {/if}
</div>
<ErrorText message={error} />

{#if !challenges && !error}
  <LoadingState rows={3} />
{:else}
  <Tabs {tabs} bind:value={tab}>
    {#snippet panel(value)}
      {@const list = listFor(value)}
      {#if !list}
        <LoadingState rows={2} />
      {:else if list.length === 0}
        <EmptyState message={emptyFor(value)}>
          {#snippet action()}
            {#if isAdmin && value === "open"}<Button onclick={() => (creating = true)}>Create one</Button>{/if}
          {/snippet}
        </EmptyState>
      {:else}
        <ul class="flex flex-col gap-3">
          {#each list as challenge (challenge.id)}
            <li><ChallengeCard {challenge} /></li>
          {/each}
        </ul>
      {/if}
    {/snippet}
  </Tabs>
{/if}

{#if isAdmin}
  <Sheet
    bind:open={creating}
    title="New challenge"
    description="Players join in the window and type the text once. The season cannot end while a challenge is open."
  >
    <CreateForm
      oncreated={(challenge) => {
        creating = false;
        void load();
        void goto(`/challenges/${challenge.id}`);
      }}
    />
  </Sheet>
{/if}
