<script lang="ts" module>
  export type Tip = { id: number; from: string; to: string; amount: number; message: string | null; at: string };
</script>

<script lang="ts">
  import { Amount, Avatar } from "#lib/ui/index.ts";
  import { whenBangkok } from "#lib/ledger.ts";

  let { tips }: { tips: Tip[] } = $props();
</script>

<ul class="flex flex-col gap-3">
  {#each tips as tip (tip.id)}
    <li class="flex items-center gap-3 rounded-card border border-border bg-surface p-4" data-testid="tip">
      <Avatar name={tip.from} />
      <div class="min-w-0 flex-1">
        <p class="break-words">
          <span class="font-semibold">{tip.from}</span> tipped <span class="font-semibold">{tip.to}</span>
          {#if tip.message}<span class="ml-1">{tip.message}</span>{/if}
        </p>
        <p class="text-sm text-muted">{whenBangkok(tip.at)}</p>
      </div>
      <Amount value={tip.amount} signed size="lg" />
    </li>
  {/each}
</ul>
