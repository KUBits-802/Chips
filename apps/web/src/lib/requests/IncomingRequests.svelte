<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "#lib/api.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import { Amount, Avatar, Button, toast } from "#lib/ui/index.ts";
  import { timeLeft } from "./time.ts";
  import type { IncomingRequest } from "./types.ts";

  /** Requests waiting for the signed-in Player, with one-tap Pay and Decline. Hidden when there are none. */
  let { onpaid }: { onpaid?: (balance: number) => void } = $props();

  let requests = $state<IncomingRequest[]>([]);
  let busy = $state<string | null>(null);
  let errors = $state<Record<string, { message: string; loan: boolean }>>({});
  let now = $state(Date.now());

  async function load() {
    const { data } = await api.api.requests.incoming.get();
    if (data) requests = data.requests;
  }

  onMount(() => {
    void load();
    const tick = setInterval(() => (now = Date.now()), 30000);
    const off = onLive((event) => {
      if (event.type === "hello" || (event.type === "notification" && event.notification.kind.startsWith("request."))) void load();
    });
    return () => {
      clearInterval(tick);
      off();
    };
  });

  const settle = (id: string) => (requests = requests.filter((r) => r.id !== id));

  async function pay(request: IncomingRequest) {
    busy = request.id;
    delete errors[request.id];
    const { data, error } = await api.api.requests.shares({ id: request.id }).pay.post();
    busy = null;
    if (error || !data) {
      const kind = (error?.value as { error?: string } | undefined)?.error;
      if (kind === "insufficient_for_request") {
        errors[request.id] = { message: messageForFailure(error), loan: true };
      } else if (error?.status === 409 || error?.status === 404) {
        // Closed elsewhere (cancelled, expired, already paid): say so, then drop it from the list.
        toast(messageForFailure(error), { tone: "error" });
        void load();
      } else {
        errors[request.id] = { message: messageForFailure(error), loan: false };
      }
      return;
    }
    settle(request.id);
    toast(`Paid ${request.from} ${request.amount.toLocaleString("en-US")} chips`, { description: request.gameTag });
    if (data.balance !== undefined) onpaid?.(data.balance);
  }

  async function decline(request: IncomingRequest) {
    busy = request.id;
    delete errors[request.id];
    const { error } = await api.api.requests.shares({ id: request.id }).decline.post();
    busy = null;
    if (error) {
      toast(messageForFailure(error), { tone: "error" });
      void load();
      return;
    }
    settle(request.id);
  }
</script>

{#if requests.length > 0}
  <section class="mt-4" aria-labelledby="requests-heading" data-testid="incoming-requests">
    <h2 id="requests-heading" class="mb-3 text-sm font-semibold text-muted">Requests for you</h2>
    <ul class="flex flex-col gap-3">
      {#each requests as request (request.id)}
        <li class="rounded-card border border-border bg-surface p-4" data-testid="incoming-request">
          <div class="flex items-center gap-3">
            <Avatar name={request.from} />
            <div class="min-w-0 flex-1">
              <p class="break-words"><span class="font-semibold">{request.from}</span> asks you for</p>
              <p class="text-sm text-muted">{request.gameTag} · {timeLeft(request.expiresAt, now)}</p>
            </div>
            <Amount value={request.amount} size="lg" />
          </div>
          {#if errors[request.id]}
            <p class="mt-3 text-sm text-red" role="alert">
              {errors[request.id]!.message}
              {#if errors[request.id]!.loan}
                <a href="/loans" class="ml-1 font-semibold underline">Go to Loans</a>
              {/if}
            </p>
          {/if}
          <div class="mt-3 grid grid-cols-2 gap-3">
            <Button variant="ghost" class="border border-border" disabled={busy === request.id} onclick={() => decline(request)}>Decline</Button>
            <Button disabled={busy === request.id} onclick={() => pay(request)}>Pay</Button>
          </div>
        </li>
      {/each}
    </ul>
  </section>
{/if}
