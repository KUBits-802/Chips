<script lang="ts" module>
  export type DropdownItem = {
    label: string;
    onselect: () => void;
    /** Red text, for destructive actions. */
    destructive?: boolean;
  };
</script>

<script lang="ts">
  import { DropdownMenu } from "bits-ui";
  import type { Snippet } from "svelte";
  import { cn } from "./cn.ts";

  /** Menu button. `trigger` is the button's content; give `label` for screen readers. */
  let {
    items,
    label,
    trigger,
    class: className,
  }: { items: DropdownItem[]; label: string; trigger: Snippet; class?: string } = $props();
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger
    aria-label={label}
    class={cn(
      "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-control hover:bg-surface-2",
      className,
    )}
  >
    {@render trigger()}
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      align="end"
      sideOffset={4}
      class="z-50 min-w-44 animate-fade-in rounded-card border border-border bg-surface-2 p-1"
    >
      {#each items as item (item.label)}
        <DropdownMenu.Item
          onSelect={item.onselect}
          class={cn(
            "flex min-h-11 cursor-pointer items-center rounded-control px-3 text-sm data-highlighted:bg-border",
            item.destructive ? "text-red" : "text-text",
          )}
        >
          {item.label}
        </DropdownMenu.Item>
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>
