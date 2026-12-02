<script lang="ts" module>
  export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive";
</script>

<script lang="ts">
  import { Button } from "bits-ui";
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import { cn } from "./cn.ts";

  type Props = Omit<HTMLButtonAttributes, "class" | "children"> & {
    children?: Snippet;
    class?: string;
    variant?: ButtonVariant;
    /** Square icon-only button (44px). Pass an aria-label. */
    icon?: boolean;
  };

  let { variant = "primary", icon = false, class: className, children, ...rest }: Props = $props();

  const variants: Record<ButtonVariant, string> = {
    primary: "bg-felt text-text hover:brightness-110",
    secondary: "bg-surface-2 text-text border border-border hover:brightness-125",
    ghost: "bg-transparent text-text hover:bg-surface-2",
    destructive: "bg-red text-text hover:brightness-110",
  };
</script>

<Button.Root
  class={cn(
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-control text-sm font-semibold transition select-none disabled:pointer-events-none disabled:opacity-50",
    icon ? "min-w-11" : "px-4",
    variants[variant],
    className,
  )}
  {...rest}
>
  {@render children?.()}
</Button.Root>
