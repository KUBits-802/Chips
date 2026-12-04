<script lang="ts">
  import { Bell } from "@lucide/svelte";
  import { untrack } from "svelte";
  import { Avatar, Button, EmptyState, Sheet, cn } from "#lib/ui/index.ts";
  import { whenBangkok } from "#lib/ledger.ts";
  import { describeNotification } from "./describe.ts";
  import { live, loadNotifications, markAllRead } from "./live.svelte.ts";

  let open = $state(false);
  /** Ids that were unread when the list opened: they keep their dot while it stays open. */
  let fresh = $state<Set<number>>(new Set());

  const unreadIds = () => new Set(live.notifications.filter((n) => !n.read).map((n) => n.id));

  // Runs when the list opens only (untrack: marking read changes `live`, which must not re-run it).
  $effect(() => {
    if (!open) return;
    untrack(() => {
      fresh = unreadIds();
      void loadNotifications().then(() => {
        fresh = unreadIds();
        void markAllRead();
      });
    });
  });
</script>

<div class="relative">
  <Button
    variant="ghost"
    icon
    aria-label={live.unread > 0 ? `Notifications, ${live.unread} unread` : "Notifications"}
    onclick={() => (open = true)}
  >
    <Bell size={20} />
  </Button>
  {#if live.unread > 0}
    <span
      class="tabular pointer-events-none absolute top-1 right-1 flex min-w-5 items-center justify-center rounded-full bg-gold px-1 text-xs font-semibold text-bg"
      data-testid="unread-count"
    >
      {live.unread > 99 ? "99+" : live.unread}
    </span>
  {/if}
</div>

<Sheet bind:open title="Notifications" description="Recent events involving you." side="bottom">
  {#if live.notifications.length === 0}
    <EmptyState message="Nothing yet. Transfers and tips to you show up here." />
  {:else}
    <ul class="flex flex-col gap-2" data-testid="notification-list">
      {#each live.notifications as n (n.id)}
        {@const words = describeNotification(n)}
        <li
          class={cn(
            "flex items-start gap-3 rounded-card border bg-surface-2 p-3",
            words.tone === "gold" ? "border-gold" : "border-border",
          )}
        >
          {#if "from" in n.data}
            <Avatar name={n.data.from} />
          {:else}
            <Avatar name="Khips" />
          {/if}
          <div class="min-w-0 flex-1">
            <p class={cn("break-words text-sm font-semibold", words.tone === "gold" && "text-gold")}>{words.title}</p>
            {#if words.detail}<p class="break-words text-sm">{words.detail}</p>{/if}
            <p class="text-xs text-muted">{whenBangkok(n.at)}</p>
          </div>
          {#if fresh.has(n.id)}
            <span class="mt-1 size-2 shrink-0 rounded-full bg-gold" role="img" aria-label="Unread"></span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</Sheet>
