<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import {
    Avatar,
    Button,
    Dialog,
    EmptyState,
    ErrorText,
    Field,
    Input,
    LoadingState,
    toast,
  } from "#lib/ui/index.ts";

  type Signup = { id: string; username: string; createdAt: Date | string };

  let signups = $state<Signup[] | null>(null);
  let loadError = $state<string | null>(null);

  let target = $state<{ signup: Signup; decision: "approve" | "reject" } | null>(null);
  let open = $state(false);
  let reason = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  async function load() {
    const { data, error: failure } = await api.api.admin.signups.get();
    if (failure) loadError = messageForFailure(failure);
    else signups = data as Signup[];
  }
  onMount(load);

  function decide(signup: Signup, decision: "approve" | "reject") {
    target = { signup, decision };
    reason = "";
    error = null;
    open = true;
  }

  async function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (!target) return;
    busy = true;
    error = null;
    const { signup, decision } = target;
    const route = api.api.admin.signups({ id: signup.id });
    const { error: failure } =
      decision === "approve" ? await route.approve.post({ reason }) : await route.reject.post({ reason });
    busy = false;
    if (failure) {
      error = messageForFailure(failure);
      if (failure.status === 409 || failure.status === 404) await load();
      return;
    }
    open = false;
    toast(decision === "approve" ? `${signup.username} approved` : `${signup.username} rejected`);
    await load();
  }
</script>

<PageHeading title="Admin" />

<a
  href="/admin/accounts"
  class="mb-6 flex min-h-11 items-center justify-between rounded-card border border-border bg-surface px-4 py-3 font-semibold hover:bg-surface-2"
>
  Accounts
  <span class="text-sm font-normal text-muted">Freeze, reset password, add admin</span>
</a>
<a
  href="/admin/chips"
  class="mb-6 flex min-h-11 items-center justify-between rounded-card border border-border bg-surface px-4 py-3 font-semibold hover:bg-surface-2"
>
  Chips
  <span class="text-sm font-normal text-muted">Grant, remove, reverse</span>
</a>

<a
  href="/admin/daily-reward"
  class="mb-6 flex min-h-11 items-center justify-between rounded-card border border-border bg-surface px-4 py-3 font-semibold hover:bg-surface-2"
>
  Daily reward
  <span class="text-sm font-normal text-muted">Base, step and cap</span>
</a>

<section aria-labelledby="pending-heading" class="flex flex-col gap-3">
  <h2 id="pending-heading" class="text-sm font-semibold text-muted">Pending signups</h2>
  <ErrorText message={loadError} />
  {#if !signups && !loadError}
    <LoadingState rows={3} />
  {:else if signups && signups.length === 0}
    <EmptyState message="No signups waiting." />
  {:else if signups}
    <ul class="flex flex-col gap-3">
      {#each signups as signup (signup.id)}
        <li class="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
          <div class="flex items-center gap-3">
            <Avatar name={signup.username} />
            <div class="min-w-0">
              <p class="truncate font-semibold">{signup.username}</p>
              <p class="text-sm text-muted">
                Signed up {new Date(signup.createdAt).toLocaleString("en-GB", {
                  timeZone: "Asia/Bangkok",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <Button onclick={() => decide(signup, "approve")}>Approve</Button>
            <Button variant="destructive" onclick={() => decide(signup, "reject")}>Reject</Button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<Dialog
  bind:open
  title={target?.decision === "reject" ? "Reject signup" : "Approve signup"}
  description={target ? `${target.signup.username} — the reason goes in the public audit log.` : undefined}
>
  <form onsubmit={confirm} class="flex flex-col gap-4">
    <Field label="Reason">
      <Input bind:value={reason} invalid={!!error} />
    </Field>
    <ErrorText message={error} />
    <Button type="submit" variant={target?.decision === "reject" ? "destructive" : "primary"} disabled={busy}>
      {target?.decision === "reject" ? "Reject" : "Approve"}
    </Button>
  </form>
</Dialog>
