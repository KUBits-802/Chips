<script lang="ts">
  import { api } from "#lib/api.ts";
  import type { ChallengeView } from "#lib/challenges/status.ts";
  import { toIso } from "#lib/challenges/status.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Button, ErrorText, Field, Input, toast } from "#lib/ui/index.ts";

  /** The admin's create form. Window times are local inputs; the server stores UTC and validates the order. */
  let { oncreated }: { oncreated: (challenge: ChallengeView) => void } = $props();

  let text = $state("");
  let prize = $state("");
  let entryFee = $state("0");
  let opensAt = $state("");
  let closesAt = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    busy = true;
    const { data, error: failure } = await api.api.admin.challenges.post({
      text,
      prize: /^\d+$/.test(prize.trim()) ? Number(prize.trim()) : prize.trim(),
      entryFee: /^\d+$/.test(entryFee.trim()) ? Number(entryFee.trim()) : entryFee.trim(),
      opensAt: toIso(opensAt),
      closesAt: toIso(closesAt),
    });
    busy = false;
    if (failure || !data) {
      error = messageForFailure(failure);
      return;
    }
    toast("Challenge created", { description: "Players see it under Open." });
    oncreated(data);
  }
</script>

<form class="flex flex-col gap-4" onsubmit={submit} data-testid="create-form">
  <Field label="The text to type" error={error}>
    <textarea
      bind:value={text}
      rows={4}
      lang="th"
      placeholder="Paste or type the text players must type"
      class="w-full rounded-control border border-border bg-surface-2 p-3 text-base text-text focus-visible:border-felt"
      data-testid="create-text"
    ></textarea>
  </Field>
  <div class="grid grid-cols-2 gap-3">
    <Field label="Prize (from Mint)">
      <Input bind:value={prize} inputmode="numeric" placeholder="100" required data-testid="create-prize" />
    </Field>
    <Field label="Entry fee (0 = free)">
      <Input bind:value={entryFee} inputmode="numeric" placeholder="0" data-testid="create-fee" />
    </Field>
  </div>
  <div class="grid grid-cols-2 gap-3">
    <Field label="Opens">
      <Input bind:value={opensAt} type="datetime-local" required data-testid="create-opens" />
    </Field>
    <Field label="Closes">
      <Input bind:value={closesAt} type="datetime-local" required data-testid="create-closes" />
    </Field>
  </div>
  <Button type="submit" disabled={busy}>Create challenge</Button>
</form>
