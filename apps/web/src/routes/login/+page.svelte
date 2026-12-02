<script lang="ts">
  import { goto } from "$app/navigation";
  import { api } from "#lib/api.ts";

  let username = $state("");
  let password = $state("");
  let error = $state<string | null>(null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    const { error: failure } = await api.api.auth.login.post({ username, password });
    if (!failure) {
      await goto("/");
      return;
    }
    error =
      failure.status === 429
        ? "Too many attempts. Try again later."
        : "Wrong username or password.";
  }
</script>

<h1>Chips</h1>
<form onsubmit={submit}>
  <label>
    Username
    <input bind:value={username} autocomplete="username" autocapitalize="none" required />
  </label>
  <label>
    Password
    <input type="password" bind:value={password} autocomplete="current-password" required />
  </label>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <button type="submit">Log in</button>
</form>
