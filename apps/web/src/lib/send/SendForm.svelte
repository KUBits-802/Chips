<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import RequestForm from "#lib/requests/RequestForm.svelte";
  import { Amount, Button, ErrorText, Field, Input, Tabs, toast } from "#lib/ui/index.ts";

  type Kind = "transfer" | "game" | "tip";

  let {
    balance,
    onsent,
    onrequested,
  }: { balance: number; onsent: (newBalance: number, kind: Kind) => void; onrequested?: () => void } = $props();

  const tabs = [
    { value: "transfer", label: "Transfer" },
    { value: "game", label: "Game" },
    { value: "tip", label: "Tip" },
    { value: "request", label: "Request" },
  ];

  let tab = $state("transfer");
  const kind = $derived<Kind>(tab === "game" ? "game" : tab === "tip" ? "tip" : "transfer");
  let to = $state("");
  let amount = $state("");
  let note = $state("");
  let gameTag = $state("");
  let recipients = $state<string[]>([]);
  let tags = $state<string[]>([]);
  let error = $state<string | null>(null);
  let fieldError = $state<{ to?: string; amount?: string; gameTag?: string; note?: string }>({});
  let sending = $state(false);

  const fieldFor: Record<string, keyof typeof fieldError> = {
    recipient_required: "to",
    recipient_not_found: "to",
    recipient_not_active: "to",
    recipient_is_admin: "to",
    cannot_send_to_self: "to",
    invalid_amount: "amount",
    insufficient_balance: "amount",
    game_tag_required: "gameTag",
    game_tag_too_long: "gameTag",
    note_too_long: "note",
  };

  onMount(async () => {
    const [who, known] = await Promise.all([api.api.transfers.recipients.get(), api.api["game-tags"].get({ query: {} })]);
    if (who.data) recipients = who.data.players.map((p) => p.username);
    if (known.data) tags = known.data.tags.map((t) => t.label);
  });

  const noteLabel = $derived(kind === "tip" ? "Message (optional)" : "Note (optional)");

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    fieldError = {};
    const typed = amount.trim();
    const parsed = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
    sending = true;
    const { data, error: failure } = await api.api.transfers.post({
      kind,
      to,
      amount: parsed,
      ...(note.trim() ? { note } : {}),
      ...(kind === "game" ? { gameTag } : {}),
    });
    sending = false;
    if (failure || !data) {
      const raw = failure?.value as { error?: string } | undefined;
      const message = messageForFailure(failure);
      const field = raw?.error ? fieldFor[raw.error] : undefined;
      if (field) fieldError = { [field]: message };
      else error = message;
      return;
    }
    const message = kind === "tip" ? note.trim() : "";
    toast(`Sent ${data.amount.toLocaleString("en-US")} chips to ${data.to}`, message ? { description: message } : {});
    amount = "";
    note = "";
    gameTag = "";
    onsent(data.balance, kind);
  }
</script>

<section class="rounded-card border border-border bg-surface p-4" aria-label="Send chips">
  <div class="mb-2 flex items-baseline justify-between">
    <span class="text-sm text-muted">Your balance</span>
    <Amount value={balance} size="lg" animate />
  </div>

  <!-- Tabs mounts every panel; the one shared form lives below so ids and fields are not duplicated. -->
  <Tabs {tabs} bind:value={tab}>
    {#snippet panel()}{/snippet}
  </Tabs>
  <div class="pt-4">
    {#if tab === "request"}
      <RequestForm {onrequested} />
    {:else}
      <form onsubmit={submit} class="flex flex-col gap-4" data-testid="send-form">
        <Field label="To" error={fieldError.to}>
          <Input bind:value={to} list="recipients" placeholder="username" autocomplete="off" autocapitalize="none" invalid={!!fieldError.to} />
        </Field>
        <datalist id="recipients">
          {#each recipients as name (name)}<option value={name}></option>{/each}
        </datalist>

        {#if kind === "game"}
          <Field label="Game tag" error={fieldError.gameTag}>
            <Input bind:value={gameTag} list="game-tags" placeholder="e.g. Pok Deng" maxlength={64} autocomplete="off" invalid={!!fieldError.gameTag} />
          </Field>
          <datalist id="game-tags">
            {#each tags as label (label)}<option value={label}></option>{/each}
          </datalist>
        {/if}

        <Field label="Amount" error={fieldError.amount}>
          <Input bind:value={amount} inputmode="numeric" placeholder="0" class="tabular" autocomplete="off" invalid={!!fieldError.amount} />
        </Field>

        <Field label={noteLabel} error={fieldError.note}>
          <Input bind:value={note} placeholder={kind === "tip" ? "Say something, e.g. 🎉" : "What was it for?"} maxlength={280} invalid={!!fieldError.note} />
        </Field>

        <ErrorText message={error} />
        <Button type="submit" disabled={sending} class="w-full">
          {kind === "tip" ? "Send tip" : kind === "game" ? "Send game transfer" : "Send chips"}
        </Button>
      </form>
    {/if}
  </div>
</section>
