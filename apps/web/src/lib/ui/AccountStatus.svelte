<script lang="ts">
  import type { Snippet } from "svelte";
  import Wordmark from "./Wordmark.svelte";

  /** Full-screen state for a frozen or pending account. `reason` is the admin's Reason, when there is one. */
  let {
    status,
    reason,
    actions,
  }: { status: "frozen" | "pending"; reason?: string | null | undefined; actions?: Snippet } =
    $props();

  const copy = {
    frozen: {
      title: "Account frozen",
      body: "An admin froze your account, so you cannot move chips until it is unfrozen.",
      tone: "text-red",
    },
    pending: {
      title: "Waiting for approval",
      body: "An admin has to approve your signup before you can play.",
      tone: "text-text",
    },
  } as const;
  const c = $derived(copy[status]);
</script>

<div class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-bg px-6 text-center">
  <Wordmark />
  <h1 class="font-display text-4xl tracking-wide {c.tone}">{c.title}</h1>
  <p class="max-w-sm text-muted">{c.body}</p>
  {#if reason}
    <p class="max-w-sm rounded-card border border-border bg-surface px-4 py-3">
      <span class="block text-sm text-muted">Reason</span>
      {reason}
    </p>
  {/if}
  {@render actions?.()}
</div>
