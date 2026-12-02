<script lang="ts">
  import type { HTMLInputAttributes } from "svelte/elements";
  import { cn } from "./cn.ts";

  let {
    value = $bindable(),
    invalid = false,
    class: className,
    ...rest
  }: Omit<HTMLInputAttributes, "class"> & { invalid?: boolean; class?: string } = $props();
</script>

<input
  bind:value
  aria-invalid={invalid || undefined}
  class={cn(
    "min-h-11 w-full rounded-control border bg-surface-2 px-3 text-base text-text focus-visible:border-felt disabled:opacity-50",
    invalid ? "border-red" : "border-border",
    className,
  )}
  {...rest}
/>
