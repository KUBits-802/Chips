<script lang="ts">
  import { Dialog } from "bits-ui";
  import { X } from "@lucide/svelte";
  import type { Snippet } from "svelte";
  import { cn } from "./cn.ts";

  /** A panel that slides from the bottom (phone default) or the right edge. */
  let {
    open = $bindable(false),
    title,
    description,
    side = "bottom",
    children,
  }: {
    open?: boolean;
    title: string;
    description?: string;
    side?: "bottom" | "right";
    children: Snippet;
  } = $props();
</script>

<Dialog.Root bind:open>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-40 animate-fade-in bg-black/60" />
    <Dialog.Content
      class={cn(
        "fixed z-50 border-border bg-surface p-5",
        side === "bottom"
          ? "inset-x-0 bottom-0 max-h-[85dvh] animate-slide-up overflow-y-auto rounded-t-card border-t"
          : "inset-y-0 right-0 w-full max-w-sm animate-slide-left overflow-y-auto border-l",
      )}
    >
      <Dialog.Title class="font-display text-2xl tracking-wide">{title}</Dialog.Title>
      {#if description}
        <Dialog.Description class="mt-1 text-sm text-muted">{description}</Dialog.Description>
      {/if}
      <div class="mt-4">{@render children()}</div>
      <Dialog.Close
        aria-label="Close"
        class="absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-control text-muted hover:bg-surface-2"
      >
        <X size={20} />
      </Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
