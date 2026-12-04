<script lang="ts">
  import { goto } from "$app/navigation";
  import { api } from "#lib/api.ts";
  import { Button, ErrorText, Field, Input, Wordmark } from "#lib/ui/index.ts";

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

<div class="flex min-h-dvh items-center justify-center p-4">
  <div class="w-full max-w-sm rounded-card border border-border bg-surface p-6">
    <div class="mb-6 flex justify-center"><Wordmark /></div>
    <h1 class="mb-4 font-display text-3xl tracking-wide">Log in</h1>
    <form onsubmit={submit} class="flex flex-col gap-4">
      <Field label="Username">
        <Input bind:value={username} autocomplete="username" autocapitalize="none" required />
      </Field>
      <Field label="Password">
        <Input
          type="password"
          bind:value={password}
          autocomplete="current-password"
          invalid={!!error}
          required
        />
      </Field>
      <ErrorText message={error} />
      <Button type="submit">Log in</Button>
    </form>
    <p class="mt-4 text-center text-sm text-muted">
      New here? <a href="/signup" class="inline-flex min-h-11 items-center text-text underline">Sign up</a>
    </p>
  </div>
</div>
