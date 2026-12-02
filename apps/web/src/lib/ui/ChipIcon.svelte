<script lang="ts">
  /** The Khips chip mark. Uses currentColor: denomination colors are never UI colors. */
  let { size = 16, class: className }: { size?: number; class?: string | undefined } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  aria-hidden="true"
  class={className}
>
  <circle cx="12" cy="12" r="10" stroke-width="2" />
  <circle cx="12" cy="12" r="5.5" stroke-width="1.5" />
  <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke-width="3" />
</svg>
