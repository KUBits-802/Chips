<script lang="ts">
  import Skeleton from "./Skeleton.svelte";

  /** Skeleton rows shaped like a list of cards. For other shapes, compose `Skeleton` directly. */
  let { rows = 3 }: { rows?: number } = $props();
</script>

<div class="flex flex-col gap-3" aria-busy="true" aria-label="Loading">
  {#each { length: rows } as _, i (i)}
    <Skeleton class="h-16 rounded-card" />
  {/each}
</div>
