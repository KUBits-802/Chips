<script lang="ts">
  import { page } from "$app/state";
  import { Bell } from "@lucide/svelte";
  import type { Snippet } from "svelte";
  import { Avatar, Button, Dropdown, Wordmark, cn } from "#lib/ui/index.ts";
  import { isActive, tabsFor, type Role } from "./nav.ts";

  /**
   * The signed-in frame: top bar, bottom tab bar on phones, left sidebar from `md` up.
   * Pages render into `children` and need no chrome of their own.
   */
  let {
    username,
    role,
    onlogout,
    children,
  }: { username: string; role: Role; onlogout: () => void; children: Snippet } = $props();

  const tabs = $derived(tabsFor(role));
</script>

<div class="min-h-dvh bg-bg md:pl-60">
  <aside
    class="fixed inset-y-0 left-0 hidden w-60 flex-col gap-6 border-r border-border bg-surface p-4 md:flex"
  >
    <div class="flex h-10 items-center px-2"><Wordmark /></div>
    <nav aria-label="Main" class="flex flex-col gap-1">
      {#each tabs as tab (tab.href)}
        {@const active = isActive(tab, page.url.pathname)}
        <a
          href={tab.href}
          aria-current={active ? "page" : undefined}
          class={cn(
            "flex min-h-11 items-center gap-3 rounded-control px-3 text-sm font-semibold",
            active ? "bg-felt text-text" : "text-muted hover:bg-surface-2 hover:text-text",
          )}
        >
          <tab.icon size={20} />
          {tab.label}
        </a>
      {/each}
    </nav>
  </aside>

  <header
    class="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-surface px-4"
  >
    <div class="md:hidden"><Wordmark /></div>
    <div class="ml-auto flex items-center gap-1">
      <!-- Placeholder: the notification feed lands with its own ticket. -->
      <Button variant="ghost" icon aria-label="Notifications"><Bell size={20} /></Button>
      <Dropdown
        label="Account menu"
        items={[{ label: "Log out", onselect: onlogout, destructive: true }]}
        class="gap-2 px-1"
      >
        {#snippet trigger()}
          <Avatar name={username} size={32} />
          <span class="hidden text-sm md:inline">{username}</span>
        {/snippet}
      </Dropdown>
    </div>
  </header>

  <main class="w-full max-w-3xl p-4 pb-24 md:p-8">
    {@render children()}
  </main>

  <nav
    aria-label="Main"
    class="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
  >
    {#each tabs as tab (tab.href)}
      {@const active = isActive(tab, page.url.pathname)}
      <a
        href={tab.href}
        aria-current={active ? "page" : undefined}
        class={cn(
          "flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-semibold",
          active ? "text-text" : "text-muted",
        )}
      >
        <span
          class={cn(
            "inline-flex h-7 w-12 items-center justify-center rounded-full",
            active && "bg-felt",
          )}
        >
          <tab.icon size={24} />
        </span>
        {tab.label}
      </a>
    {/each}
  </nav>
</div>
