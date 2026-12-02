<script lang="ts">
  import { cn } from "./cn.ts";

  /** Colored initials; the color comes from the username, so it is stable everywhere. */
  let {
    name,
    size = 40,
    class: className,
  }: { name: string; size?: number; class?: string } = $props();

  const hue = $derived.by(() => {
    let h = 0;
    for (const ch of name.toLowerCase()) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
    return h;
  });
  const initials = $derived([...name.trim()].slice(0, 2).join("").toUpperCase() || "?");
</script>

<span
  aria-hidden="true"
  class={cn(
    "inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-bg",
    className,
  )}
  style:width="{size}px"
  style:height="{size}px"
  style:font-size="{Math.round(size * 0.4)}px"
  style:background="hsl({hue} 55% 62%)"
>
  {initials}
</span>
