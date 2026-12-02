<script lang="ts">
  import type { Snippet } from "svelte";

  /** One short sentence plus the next action, e.g. "No loans yet." + an "Offer a loan" button. */
  let { message, action }: { message: string; action?: Snippet } = $props();
</script>

<div class="flex flex-col items-center gap-4 rounded-card border border-border bg-surface px-6 py-10 text-center">
  <p class="text-muted">{message}</p>
  {@render action?.()}
</div>
