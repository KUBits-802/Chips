<script lang="ts">
  import { cn } from "./cn.ts";

  /** Placeholder block: size it with classes to match the content (`class="h-4 w-32"`). */
  let { class: className }: { class?: string } = $props();
</script>

<div aria-hidden="true" class={cn("animate-pulse rounded-control bg-surface-2", className)}></div>
