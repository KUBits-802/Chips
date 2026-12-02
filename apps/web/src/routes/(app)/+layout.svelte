<script lang="ts">
  import { goto } from "$app/navigation";
  import { onDestroy, onMount } from "svelte";
  import { connectLive, disconnectLive } from "#lib/live/live.svelte.ts";
  import { api } from "#lib/api.ts";
  import AppShell from "#lib/shell/AppShell.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { AccountStatus, Button, Skeleton } from "#lib/ui/index.ts";

  let { children } = $props();

  async function logout() {
    disconnectLive();
    await api.api.auth.logout.post();
    session.me = null;
    await goto("/login");
  }

  onMount(async () => {
    const { data } = await api.api.me.get();
    if (!data) {
      await goto("/login");
      return;
    }
    session.me = data;
    if (data.status === "active" || data.status === "frozen") connectLive();
  });

  onDestroy(disconnectLive);
</script>

{#if !session.me}
  <div class="min-h-dvh p-4" aria-busy="true">
    <Skeleton class="h-10 w-40" />
  </div>
{:else if session.me.status === "frozen" || session.me.status === "pending"}
  <AccountStatus status={session.me.status} reason={session.me.reason}>
    {#snippet actions()}
      <Button variant="secondary" onclick={logout}>Log out</Button>
    {/snippet}
  </AccountStatus>
{:else}
  <AppShell username={session.me.username} role={session.me.role} onlogout={logout}>
    {@render children()}
  </AppShell>
{/if}
