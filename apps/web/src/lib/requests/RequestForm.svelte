<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Avatar, Button, ErrorText, Field, Input, cn, toast } from "#lib/ui/index.ts";

  /** Ask one or more players for chips after a hand. The Game tag follows the same rules as a game transfer. */
  let { onrequested }: { onrequested?: () => void } = $props();

  let players = $state<string[]>([]);
  let tags = $state<string[]>([]);
  let chosen = $state<string[]>([]);
  let amount = $state("");
  let gameTag = $state("");
  let error = $state<string | null>(null);
  let fieldError = $state<{ payers?: string; amount?: string; gameTag?: string }>({});
  let sending = $state(false);

  const fieldFor: Record<string, keyof typeof fieldError> = {
    payers_required: "payers",
    too_many_payers: "payers",
    cannot_request_from_self: "payers",
    payer_not_found: "payers",
    payer_is_admin: "payers",
    payer_not_active: "payers",
    invalid_amount: "amount",
    game_tag_required: "gameTag",
    game_tag_too_long: "gameTag",
  };

  onMount(async () => {
    const [who, known] = await Promise.all([api.api.transfers.recipients.get(), api.api["game-tags"].get({ query: {} })]);
    if (who.data) players = who.data.players.map((p) => p.username);
    if (known.data) tags = known.data.tags.map((t) => t.label);
  });

  const toggle = (name: string) => (chosen = chosen.includes(name) ? chosen.filter((n) => n !== name) : [...chosen, name]);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    fieldError = {};
    const typed = amount.trim();
    sending = true;
    const { data, error: failure } = await api.api.requests.post({
      payers: chosen,
      amount: /^\d+$/.test(typed) ? Number(typed) : Number.NaN,
      gameTag,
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
    const names = data.shares.map((s) => s.payer).join(", ");
    toast(`Asked ${names} for ${data.amount.toLocaleString("en-US")} chips`, { description: data.gameTag });
    chosen = [];
    amount = "";
    gameTag = "";
    onrequested?.();
  }
</script>

<form onsubmit={submit} class="flex flex-col gap-4" data-testid="request-form">
  <fieldset class="block">
    <legend class="mb-1 block text-sm text-muted">Ask</legend>
    <div class="flex flex-wrap gap-2">
      {#each players as name (name)}
        <button
          type="button"
          aria-pressed={chosen.includes(name)}
          onclick={() => toggle(name)}
          class={cn(
            "flex min-h-11 items-center gap-2 rounded-full border py-1 pr-4 pl-1 text-sm font-semibold transition select-none",
            chosen.includes(name) ? "border-text bg-felt" : "border-border bg-surface-2",
          )}
        >
          <Avatar {name} size={32} />
          {name}
        </button>
      {/each}
      {#if players.length === 0}<p class="text-sm text-muted">No other players yet.</p>{/if}
    </div>
    {#if fieldError.payers}<span role="alert" class="mt-1 block text-sm text-red">{fieldError.payers}</span>{/if}
  </fieldset>

  <Field label="Game tag" error={fieldError.gameTag}>
    <Input bind:value={gameTag} list="request-game-tags" placeholder="e.g. Pok Deng" maxlength={64} autocomplete="off" invalid={!!fieldError.gameTag} />
  </Field>
  <datalist id="request-game-tags">
    {#each tags as label (label)}<option value={label}></option>{/each}
  </datalist>

  <Field label={chosen.length > 1 ? "Amount from each" : "Amount"} error={fieldError.amount}>
    <Input bind:value={amount} inputmode="numeric" placeholder="0" class="tabular" autocomplete="off" invalid={!!fieldError.amount} />
  </Field>

  <ErrorText message={error} />
  <Button type="submit" disabled={sending} class="w-full">Request chips</Button>
</form>
