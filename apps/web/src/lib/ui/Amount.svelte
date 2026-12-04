<script lang="ts">
  import { Tween } from "svelte/motion";
  import { cn } from "./cn.ts";
  import ChipIcon from "./ChipIcon.svelte";
  import { formatChips } from "./format.ts";
  import { motionMs } from "./motion.svelte.ts";

  type Props = {
    value: number;
    /** Gain/loss mode: gold `+` for positive, red `−` for negative. Off = neutral `text`. */
    signed?: boolean;
    size?: "sm" | "md" | "lg" | "xl";
    /** Count up/down when `value` changes (instant under reduced motion). */
    animate?: boolean;
    class?: string;
  };

  let { value, signed = false, size = "md", animate = false, class: className }: Props = $props();

  // svelte-ignore state_referenced_locally
  const tween = new Tween(value, { duration: () => motionMs(350) });
  $effect(() => {
    if (animate) void tween.set(value);
  });
  const shown = $derived(animate ? Math.round(tween.current) : value);

  const sizes = { sm: "text-sm", md: "text-base", lg: "text-2xl", xl: "text-5xl" };
  const iconSize = { sm: 14, md: 16, lg: 22, xl: 32 };
  const sign = $derived(!signed ? "" : value > 0 ? "+" : value < 0 ? "−" : "");
  const tone = $derived(
    !signed ? "text-text" : value > 0 ? "text-gold" : value < 0 ? "text-red" : "text-text",
  );
</script>

<span class={cn("inline-flex items-center gap-1.5 tabular", sizes[size], tone, className)}>
  <ChipIcon size={iconSize[size]} class="shrink-0 opacity-80" />
  <span>{sign}{formatChips(shown)}</span>
</span>
