<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Amount, Button, ErrorText } from "#lib/ui/index.ts";
  import { timeLeft } from "./time.ts";
  import type { MyRequest, ShareStatus } from "./types.ts";

  /** The Requester's own requests: who paid, who is pending, with Cancel for unpaid parts. `refresh` re-reads when it changes. */
  let { refresh = 0 }: { refresh?: number } = $props();

  let requests = $state<MyRequest[] | null>(null);
  let error = $state<string | null>(null);
  let now = $state(Date.now());

  async function load() {
    const { data } = await api.api.requests.mine.get();
    if (data) requests = data.requests;
  }

  $effect(() => {
    void refresh;
    void load();
  });

  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 30000);
    const off = onLive((event) => {
      if (event.type === "notification" && event.notification.kind.startsWith("request.")) void load();
    });
    return () => {
      clearInterval(tick);
      off();
    };
  });

  const labels: Record<ShareStatus, string> = {
    pending: "Waiting",
    paid: "Paid",
    declined: "Declined",
    expired: "Expired",
    cancelled: "Cancelled",
  };
  const tone: Record<ShareStatus, string> = {
    pending: "text-muted",
    paid: "text-gold",
    declined: "text-red",
    expired: "text-muted",
    cancelled: "text-muted",
  };

  async function cancel(shareId: string) {
    error = null;
    const { error: failure } = await api.api.requests.shares({ id: shareId }).cancel.post();
    if (failure) error = messageForFailure(failure);
    await load();
  }
</script>

{#if requests && requests.length > 0}
  <section class="mt-8" aria-labelledby="mine-heading" data-testid="my-requests">
    <h2 id="mine-heading" class="mb-3 text-sm font-semibold text-muted">Your requests</h2>
    <ErrorText message={error} />
    <ul class="flex flex-col gap-3">
      {#each requests as request (request.id)}
        <li class="rounded-card border border-border bg-surface p-4" data-testid="my-request">
          <div class="flex items-center justify-between gap-3">
            <p class="min-w-0 break-words font-semibold">{request.gameTag}</p>
            <span class="flex items-center gap-1 text-sm text-muted">each <Amount value={request.amount} size="md" /></span>
          </div>
          <ul class="mt-2 flex flex-col">
            {#each request.shares as share (share.id)}
              <li class="flex min-h-11 items-center justify-between gap-3">
                <span class="min-w-0 break-words">{share.payer}</span>
                <span class="flex items-center gap-2">
                  <span class={`text-sm ${tone[share.status]}`}>
                    {labels[share.status]}{share.status === "pending" ? ` · ${timeLeft(request.expiresAt, now)}` : ""}
                  </span>
                  {#if share.status === "pending"}
                    <Button variant="ghost" class="border border-border" onclick={() => cancel(share.id)} aria-label={`Cancel request to ${share.payer}`}>
                      Cancel
                    </Button>
                  {/if}
                </span>
              </li>
            {/each}
          </ul>
        </li>
      {/each}
    </ul>
  </section>
{/if}
