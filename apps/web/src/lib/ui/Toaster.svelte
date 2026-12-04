<script lang="ts">
  import { cn } from "./cn.ts";
  import { dismissToast, toasts } from "./toast.svelte.ts";

  const tones = {
    default: "border-border",
    error: "border-red",
    gold: "border-gold",
  } as const;
</script>

<!-- Mount once in the root layout. Sits above the bottom tab bar on phones. -->
<div
  class="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-4"
  role="status"
  aria-live="polite"
>
  {#each toasts.items as item (item.id)}
    <button
      type="button"
      onclick={() => dismissToast(item.id)}
      class={cn(
        "pointer-events-auto w-full max-w-sm animate-slide-up rounded-card border bg-surface-2 px-4 py-3 text-left",
        tones[item.tone],
      )}
    >
      <span class={cn("block text-sm font-semibold", item.tone === "gold" && "text-gold")}>
        {item.title}
      </span>
      {#if item.description}
        <span class="block text-sm text-muted">{item.description}</span>
      {/if}
    </button>
  {/each}
</div>
