<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import type { RewardConfig } from "#lib/daily/types.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { Amount, Button, ErrorText, Field, Input, LoadingState, toast } from "#lib/ui/index.ts";

  let config = $state<RewardConfig | null>(null);
  let base = $state("");
  let step = $state("");
  let cap = $state("");
  let reason = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  const fill = (c: RewardConfig) => {
    config = c;
    base = String(c.base);
    step = String(c.step);
    cap = String(c.cap);
  };

  onMount(async () => {
    const { data, error: failure } = await api.api["daily-reward"].get();
    if (failure || !data) error = messageForFailure(failure);
    else fill(data.config);
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = null;
    const { data, error: failure } = await api.api.admin["daily-reward"].rates.post({
      base: Number(base),
      step: Number(step),
      cap: Number(cap),
      reason,
    });
    busy = false;
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    fill(data.after);
    reason = "";
    toast("Daily reward rates saved", { description: "They apply from the next claim." });
  }
</script>

<PageHeading title="Daily reward" />
{#if !config && !error}
  <LoadingState rows={2} />
{:else if !config}
  <ErrorText message={error} />
{:else}
  <p class="mb-4 text-sm text-muted">
    Day n pays base + step × (n − 1), up to the cap. A rate change applies to the next claim and goes in the public audit log.
  </p>
  <p class="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted">
    <span>Now:</span>
    <Amount value={config.base} size="sm" class="text-text" />
    <span>+</span>
    <Amount value={config.step} size="sm" class="text-text" />
    <span>per day, cap</span>
    <Amount value={config.cap} size="sm" class="text-text" />
  </p>
  <form onsubmit={save} class="flex flex-col gap-4">
    <Field label="Base (day 1)">
      <Input bind:value={base} inputmode="numeric" />
    </Field>
    <Field label="Step (added each day)">
      <Input bind:value={step} inputmode="numeric" />
    </Field>
    <Field label="Cap (most per claim)">
      <Input bind:value={cap} inputmode="numeric" />
    </Field>
    <Field label="Reason">
      <Input bind:value={reason} invalid={!!error} />
    </Field>
    <ErrorText message={error} />
    <Button type="submit" disabled={busy}>Save rates</Button>
  </form>
{/if}
