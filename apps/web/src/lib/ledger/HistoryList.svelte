<script lang="ts">
  import { Amount } from "#lib/ui/index.ts";
  import { describeEntry, whenBangkok, type HistoryEntry } from "#lib/ledger.ts";

  let { entries }: { entries: HistoryEntry[] } = $props();
</script>

<ul class="flex flex-col gap-3">
  {#each entries as e (e.id)}
    <li class="flex items-start gap-3 rounded-card border border-border bg-surface p-4" data-testid="history-entry">
      <div class="min-w-0 flex-1">
        <p class="break-words font-semibold">{describeEntry(e)}</p>
        {#if e.gameTag}<p class="break-words text-sm">{e.gameTag}</p>{/if}
        {#if e.note}<p class="break-words text-sm">{e.note}</p>{/if}
        {#if e.reason}<p class="break-words text-sm"><span class="text-muted">Reason</span> {e.reason}</p>{/if}
        <p class="mt-1 text-sm text-muted">{whenBangkok(e.at)}</p>
      </div>
      <div class="shrink-0 text-right">
        <Amount value={e.amount} signed size="lg" />
        <p class="mt-1 flex justify-end gap-1.5 text-sm text-muted">
          <span>Balance</span>
          <span class="tabular">{e.balanceAfter.toLocaleString("en-US")}</span>
        </p>
      </div>
    </li>
  {/each}
</ul>
