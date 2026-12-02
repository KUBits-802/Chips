<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { kindLabel, whenBangkok } from "#lib/ledger.ts";
  import { messageFor, messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { Amount, Avatar, Button, Dialog, EmptyState, ErrorText, Field, Input, LoadingState, Tabs, toast } from "#lib/ui/index.ts";

  type Player = { id: string; username: string; status: "active" | "frozen"; balance: number };
  type Tx = {
    id: string;
    kind: string;
    at: string;
    actor: string;
    reason: string | null;
    reverses: string | null;
    reversedBy: string | null;
    reversible: boolean;
    entries: readonly { label: string; amount: number }[];
  };
  type Action = { kind: "grant" | "remove"; player: Player } | { kind: "reverse"; tx: Tx };

  let tab = $state("players");
  let players = $state<Player[] | null>(null);
  let txs = $state<Tx[] | null>(null);
  let nextBefore = $state<number | null>(null);
  let loadError = $state<string | null>(null);

  let action = $state<Action | null>(null);
  let open = $state(false);
  let amount = $state("");
  let reason = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  const failureMessage = (failure: { status: number; value?: unknown }) =>
    failure.status === 404 ? "That player or transaction no longer exists." : messageForFailure(failure);

  async function loadPlayers() {
    const { data, error: failure } = await api.api.admin.players.get();
    if (failure) loadError = failureMessage(failure);
    else players = data as Player[];
  }
  async function loadTxs(append = false) {
    const { data, error: failure } = await api.api.admin.transactions.get({
      query: { limit: 20, ...(append && nextBefore !== null ? { before: nextBefore } : {}) },
    });
    if (failure) {
      loadError = failureMessage(failure);
      return;
    }
    const page = data as { transactions: Tx[]; nextBefore: number | null };
    txs = append && txs ? [...txs, ...page.transactions] : page.transactions;
    nextBefore = page.nextBefore;
  }
  onMount(() => {
    void loadPlayers();
    void loadTxs();
  });

  function start(next: Action) {
    action = next;
    amount = "";
    reason = "";
    error = null;
    open = true;
  }

  const titles = { grant: "Grant chips", remove: "Remove chips", reverse: "Reverse transaction" } as const;

  async function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (!action) return;
    busy = true;
    error = null;
    const current = action;
    let failure: { status: number; value?: unknown } | null = null;
    let done = "";
    if (current.kind === "reverse") {
      ({ error: failure } = await api.api.admin.transactions({ id: current.tx.id }).reverse.post({ reason }));
      done = "Transaction reversed";
    } else {
      const parsed = Number(amount.replaceAll(",", "").trim());
      if (amount.trim() === "" || !Number.isFinite(parsed)) {
        busy = false;
        error = messageFor("invalid_amount");
        return;
      }
      const body = { playerId: current.player.id, amount: parsed, reason };
      ({ error: failure } = await (current.kind === "grant" ? api.api.admin.chips.grant.post(body) : api.api.admin.chips.remove.post(body)));
      done = `${current.kind === "grant" ? "Granted" : "Removed"} ${parsed.toLocaleString("en-US")} ${current.kind === "grant" ? "to" : "from"} ${current.player.username}`;
    }
    busy = false;
    if (failure) {
      error = failureMessage(failure);
      if (failure.status === 409 || failure.status === 404) await Promise.all([loadPlayers(), loadTxs()]);
      return;
    }
    open = false;
    toast(done, { tone: current.kind === "grant" ? "gold" : "default" });
    await Promise.all([loadPlayers(), loadTxs()]);
  }

  const describeTx = (tx: Tx) => `${kindLabel(tx.kind)} · ${tx.entries.map((e) => e.label).join(", ")}`;
  const tabs = [
    { value: "players", label: "Grant or remove" },
    { value: "reverse", label: "Reverse" },
  ];
</script>

<PageHeading title="Chips" />

<a href="/admin" class="mb-2 inline-flex min-h-11 items-center text-sm text-muted underline">Back to admin</a>
<ErrorText message={loadError} />

<Tabs {tabs} bind:value={tab}>
  {#snippet panel(value)}
    {#if value === "players"}
      {#if !players}
        <LoadingState rows={4} />
      {:else if players.length === 0}
        <EmptyState message="No players yet." />
      {:else}
        <ul class="flex flex-col gap-3">
          {#each players as player (player.id)}
            <li class="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
              <div class="flex items-center gap-3">
                <Avatar name={player.username} />
                <div class="min-w-0 flex-1">
                  <p class="truncate font-semibold">{player.username}</p>
                  <p class="text-sm {player.status === 'frozen' ? 'text-red' : 'text-muted'}">{player.status}</p>
                </div>
                <Amount value={player.balance} />
              </div>
              <div class="grid grid-cols-2 gap-3">
                <Button onclick={() => start({ kind: "grant", player })}>Grant</Button>
                <Button variant="destructive" onclick={() => start({ kind: "remove", player })}>Remove</Button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    {:else if !txs}
      <LoadingState rows={4} />
    {:else if txs.length === 0}
      <EmptyState message="No transactions yet." />
    {:else}
      <ul class="flex flex-col gap-3">
        {#each txs as tx (tx.id)}
          <li class="flex flex-col gap-2 rounded-card border border-border bg-surface p-4">
            <div class="flex items-baseline justify-between gap-3">
              <p class="min-w-0 truncate font-semibold">{describeTx(tx)}</p>
              <p class="shrink-0 text-xs text-muted">{whenBangkok(tx.at)}</p>
            </div>
            <ul class="flex flex-col gap-1">
              {#each tx.entries as entry}
                <li class="flex items-center justify-between text-sm">
                  <span class="text-muted">{entry.label}</span>
                  <Amount value={entry.amount} signed size="sm" />
                </li>
              {/each}
            </ul>
            <p class="text-sm text-muted">by {tx.actor}{tx.reason ? ` · ${tx.reason}` : ""}</p>
            {#if tx.reversedBy}
              <p class="text-sm text-red">Reversed</p>
            {:else if tx.reverses}
              <p class="text-sm text-muted">Undoes an earlier transaction</p>
            {/if}
            {#if tx.reversible}
              <Button variant="secondary" onclick={() => start({ kind: "reverse", tx })}>Reverse</Button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if nextBefore !== null}
        <div class="mt-4"><Button variant="secondary" onclick={() => loadTxs(true)}>Load more</Button></div>
      {/if}
    {/if}
  {/snippet}
</Tabs>

<Dialog
  bind:open
  title={action ? titles[action.kind] : ""}
  description={action
    ? action.kind === "reverse"
      ? `${describeTx(action.tx)} — records a new opposite transaction. The reason goes in the public audit log.`
      : `${action.player.username} — the reason goes in the public audit log.`
    : undefined}
>
  <form onsubmit={confirm} class="flex flex-col gap-4">
    {#if action && action.kind !== "reverse"}
      <Field label="Amount">
        <Input bind:value={amount} inputmode="numeric" autocomplete="off" invalid={!!error} />
      </Field>
    {/if}
    <Field label="Reason">
      <Input bind:value={reason} invalid={!!error} />
    </Field>
    <ErrorText message={error} />
    <Button type="submit" variant={action?.kind === "grant" ? "primary" : "destructive"} disabled={busy}>
      {action ? titles[action.kind] : ""}
    </Button>
  </form>
</Dialog>
