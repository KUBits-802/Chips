<script lang="ts">
  import { Amount } from "#lib/ui/index.ts";
  import { dayBangkok, type SeasonView } from "#lib/ledger.ts";

  /** The home balance card: the only place the felt texture appears (DESIGN.md). */
  let { balance, season }: { balance: number; season: SeasonView | null } = $props();
</script>

<section class="felt-card rounded-card border border-border p-5" aria-label="Your balance">
  <p class="text-sm font-semibold uppercase tracking-wide text-text">Balance</p>
  <Amount value={balance} size="xl" animate class="mt-2 font-semibold" />
  {#if season}
    <p class="mt-3 text-sm text-text" data-testid="season-line">
      Season since {dayBangkok(season.startedAt)}
    </p>
  {/if}
</section>

<style>
  /* Felt with a subtle noise over it: an SVG turbulence tile, no image asset. */
  .felt-card {
    background-color: var(--color-felt);
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n' x='0' y='0' width='100%' height='100%'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.22 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>");
  }
</style>
