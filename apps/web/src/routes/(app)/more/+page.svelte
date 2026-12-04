<script lang="ts">
  import { CalendarDays, ChevronRight, ScrollText, Trophy } from "@lucide/svelte";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { EmptyState } from "#lib/ui/index.ts";
</script>

<PageHeading title="More" />
<nav class="mb-4 flex flex-col gap-3" aria-label="More">
  <a
    href="/more/leaderboard"
    class="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-4 hover:bg-surface-2"
  >
    <Trophy size={20} class="text-muted" />
    <span class="flex-1 font-semibold">Leaderboard</span>
    <ChevronRight size={20} class="text-muted" />
  </a>
  <a
    href="/more/audit"
    class="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-4 hover:bg-surface-2"
  >
    <ScrollText size={20} class="text-muted" />
    <span class="flex-1 font-semibold">Audit log</span>
    <ChevronRight size={20} class="text-muted" />
  </a>
  <a
    href="/more/seasons"
    class="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-4 hover:bg-surface-2"
  >
    <CalendarDays size={20} class="text-muted" />
    <span class="flex-1 font-semibold">Seasons</span>
    <ChevronRight size={20} class="text-muted" />
  </a>
</nav>
<EmptyState message="Your profile is coming soon." />
