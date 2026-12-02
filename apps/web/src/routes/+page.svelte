<script lang="ts">
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";

  let username = $state<string | null>(null);
  let role = $state<string | null>(null);

  onMount(async () => {
    const { data } = await api.api.me.get();
    if (!data) {
      await goto("/login");
      return;
    }
    username = data.username;
    role = data.role;
  });

  async function logout() {
    await api.api.auth.logout.post();
    await goto("/login");
  }
</script>

{#if username}
  <h1>Chips</h1>
  <p data-testid="whoami">Signed in as {username} ({role})</p>
  <button onclick={logout}>Log out</button>
{/if}
