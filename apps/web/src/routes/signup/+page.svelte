<script lang="ts">
  import { goto } from "$app/navigation";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Button, ErrorText, Field, Input, Wordmark } from "#lib/ui/index.ts";

  let username = $state("");
  let password = $state("");
  let error = $state<string | null>(null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    const { error: failure } = await api.api.auth.signup.post({ username, password });
    if (failure) {
      error = messageForFailure(failure);
      return;
    }
    await goto("/");
  }
</script>

<div class="flex min-h-dvh items-center justify-center p-4">
  <div class="w-full max-w-sm rounded-card border border-border bg-surface p-6">
    <div class="mb-6 flex justify-center"><Wordmark /></div>
    <h1 class="mb-1 font-display text-3xl tracking-wide">Join the group</h1>
    <p class="mb-4 text-sm text-muted">An admin approves new players before they can use chips.</p>
    <form onsubmit={submit} class="flex flex-col gap-4">
      <Field label="Username">
        <Input bind:value={username} autocomplete="username" autocapitalize="none" required />
      </Field>
      <Field label="Password">
        <Input type="password" bind:value={password} autocomplete="new-password" minlength={8} required />
      </Field>
      <ErrorText message={error} />
      <Button type="submit">Sign up</Button>
    </form>
    <p class="mt-4 text-center text-sm text-muted">
      Already signed up? <a href="/login" class="inline-flex min-h-11 items-center text-text underline">Log in</a>
    </p>
  </div>
</div>
