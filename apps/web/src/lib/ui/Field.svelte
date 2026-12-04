<script lang="ts">
  import type { Snippet } from "svelte";

  /** Label + control + inline red error (use the server's domain message). */
  let {
    label,
    error,
    children,
  }: { label: string; error?: string | null | undefined; children: Snippet } = $props();
</script>

<label class="block">
  <span class="mb-1 block text-sm text-muted">{label}</span>
  {@render children()}
  {#if error}<span role="alert" class="mt-1 block text-sm text-red">{error}</span>{/if}
</label>
