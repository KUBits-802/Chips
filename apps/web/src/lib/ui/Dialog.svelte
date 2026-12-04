<script lang="ts">
  import { Dialog } from "bits-ui";
  import { X } from "@lucide/svelte";
  import type { Snippet } from "svelte";

  let {
    open = $bindable(false),
    title,
    description,
    children,
  }: {
    open?: boolean;
    title: string;
    description?: string;
    children: Snippet;
  } = $props();
</script>

<Dialog.Root bind:open>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-40 animate-fade-in bg-black/60" />
    <Dialog.Content
      class="fixed top-1/2 left-1/2 z-50 w-[calc(100%-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 animate-fade-in rounded-card border border-border bg-surface p-5"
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
