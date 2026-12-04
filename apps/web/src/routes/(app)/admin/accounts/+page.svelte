<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { Avatar, Button, Dialog, EmptyState, ErrorText, Field, Input, LoadingState, toast } from "#lib/ui/index.ts";

  type Account = {
    id: string;
    username: string;
    role: "player" | "admin";
    status: "pending" | "active" | "rejected" | "frozen";
  };
  type Action =
    | { kind: "freeze" | "unfreeze" | "reset"; account: Account }
    | { kind: "create-admin" };

  let accounts = $state<Account[] | null>(null);
  let loadError = $state<string | null>(null);

  let action = $state<Action | null>(null);
  let open = $state(false);
  let reason = $state("");
  let password = $state("");
  let username = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  async function load() {
    const { data, error: failure } = await api.api.admin.accounts.get();
    if (failure) loadError = messageForFailure(failure);
    else accounts = data as Account[];
  }
  onMount(load);

  function start(next: Action) {
    action = next;
    reason = "";
    password = "";
    username = "";
    error = null;
    open = true;
  }

  const titles = {
    freeze: "Freeze player",
    unfreeze: "Unfreeze player",
    reset: "Reset password",
    "create-admin": "Create admin",
  } as const;

  async function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (!action) return;
    busy = true;
    error = null;
    const current = action;
    let failure: { status: number; value?: unknown } | null = null;
    let done = "";
    if (current.kind === "create-admin") {
      ({ error: failure } = await api.api.admin.admins.post({ username, password, reason }));
      done = `Admin ${username.trim().toLowerCase()} created`;
    } else {
      const route = api.api.admin.accounts({ id: current.account.id });
      const name = current.account.username;
      if (current.kind === "freeze") ({ error: failure } = await route.freeze.post({ reason }));
      else if (current.kind === "unfreeze") ({ error: failure } = await route.unfreeze.post({ reason }));
      else ({ error: failure } = await route["reset-password"].post({ reason, password }));
      done = { freeze: `${name} frozen`, unfreeze: `${name} unfrozen`, reset: `Password reset for ${name}` }[current.kind];
    }
    busy = false;
    if (failure) {
      error = messageForFailure(failure);
      if (failure.status === 409 || failure.status === 404) await load();
      return;
    }
    open = false;
    toast(done);
    await load();
  }

  const statusTone = (status: Account["status"]) => (status === "frozen" || status === "rejected" ? "text-red" : "text-muted");
</script>

<PageHeading title="Accounts" />

<div class="mb-4 flex items-center justify-between gap-3">
  <a href="/admin" class="min-h-11 content-center text-sm text-muted underline">Back to admin</a>
  <Button variant="secondary" onclick={() => start({ kind: "create-admin" })}>Create admin</Button>
</div>

<ErrorText message={loadError} />
{#if !accounts && !loadError}
  <LoadingState rows={4} />
{:else if accounts && accounts.length === 0}
  <EmptyState message="No accounts yet." />
{:else if accounts}
  <ul class="flex flex-col gap-3">
    {#each accounts as account (account.id)}
      <li class="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        <div class="flex items-center gap-3">
          <Avatar name={account.username} />
          <div class="min-w-0">
            <p class="truncate font-semibold">{account.username}</p>
            <p class="text-sm {statusTone(account.status)}">
              {account.role === "admin" ? "Admin" : "Player"} · {account.status}
            </p>
          </div>
        </div>
        {#if account.role === "player" && (account.status === "active" || account.status === "frozen")}
          <div class="grid grid-cols-2 gap-3">
            {#if account.status === "active"}
              <Button variant="destructive" onclick={() => start({ kind: "freeze", account })}>Freeze</Button>
            {:else}
              <Button onclick={() => start({ kind: "unfreeze", account })}>Unfreeze</Button>
            {/if}
            <Button variant="secondary" onclick={() => start({ kind: "reset", account })}>Reset password</Button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<Dialog
  bind:open
  title={action ? titles[action.kind] : ""}
  description={action && action.kind !== "create-admin"
    ? `${action.account.username} — the reason goes in the public audit log.`
    : "The reason goes in the public audit log."}
>
  <form onsubmit={confirm} class="flex flex-col gap-4">
    {#if action?.kind === "create-admin"}
      <Field label="Username">
        <Input bind:value={username} autocomplete="off" autocapitalize="none" />
      </Field>
    {/if}
    {#if action?.kind === "create-admin" || action?.kind === "reset"}
      <Field label={action.kind === "reset" ? "New password" : "Password"}>
        <Input bind:value={password} type="password" autocomplete="new-password" />
      </Field>
    {/if}
    <Field label="Reason">
      <Input bind:value={reason} invalid={!!error} />
    </Field>
    <ErrorText message={error} />
    <Button type="submit" variant={action?.kind === "freeze" ? "destructive" : "primary"} disabled={busy}>
      {action ? titles[action.kind] : ""}
    </Button>
  </form>
</Dialog>
