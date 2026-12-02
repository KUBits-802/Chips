<script lang="ts">
  import { onMount } from "svelte";
  import { ArrowLeft } from "@lucide/svelte";
  import { page } from "$app/state";
  import { api } from "#lib/api.ts";
  import { whenBangkok } from "#lib/ledger.ts";
  import { onLive } from "#lib/live/live.svelte.ts";
  import TypingBox from "#lib/challenges/TypingBox.svelte";
  import { headline, msUntilStart, statusLabel, windowText, type ChallengeDetailView } from "#lib/challenges/status.ts";
  import { messageForFailure } from "#lib/messages.ts";
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { Amount, Avatar, Button, EmptyState, ErrorText, Field, Input, LoadingState, toast } from "#lib/ui/index.ts";
  import { cn } from "#lib/ui/cn.ts";

  type Detail = ChallengeDetailView;

  const id = $derived(page.params.id ?? "");
  const isPlayer = $derived(session.me?.role === "player");
  const isAdmin = $derived(session.me?.role === "admin");

  let challenge = $state<Detail | null>(null);
  let missing = $state(false);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let cancelling = $state(false);
  let cancelReason = $state("");

  // Live race state: the reveal push lands before the next reload, and the progress board feeds
  // off race.progress events. The countdown runs on the server's clock (skew-corrected).
  let revealedText = $state<string | null>(null);
  let progressRows = $state<Record<string, { player: string; typed: number; total: number }>>({});
  let nowTick = $state(Date.now());
  let waitingReveal = false;
  let lastPing = 0;

  const isRace = $derived(challenge?.mode === "race");
  const racePhase = $derived(challenge?.racePhase ?? null);
  /** The text a viewer may see: withheld entirely until the server reveals it. */
  const raceText = $derived(revealedText ?? challenge?.text ?? null);
  const secondsLeft = $derived(
    challenge?.startsAt && racePhase === "countdown" ? Math.max(0, Math.ceil(msUntilStart(challenge, nowTick) / 1000)) : null,
  );

  const canJoin = $derived(
    challenge !== null &&
      isPlayer &&
      challenge.status === "open" &&
      challenge.phase === "open" &&
      !challenge.joined,
  );
  const canType = $derived(
    challenge !== null &&
      isPlayer &&
      challenge.joined &&
      challenge.myAttempt === null &&
      (isRace
        ? racePhase === "live" && raceText !== null
        : challenge.status === "open" && challenge.phase === "open"),
  );

  async function load() {
    const { data, error: failure } = await api.api.challenges({ id }).get();
    if (failure || !data) {
      if (failure?.status === 404) missing = true;
      else error = messageForFailure(failure);
      return;
    }
    challenge = data;
    // The server's copy wins once it is revealed; before that a reveal push may already hold it.
    revealedText = data.text === null ? revealedText : null;
    progressRows = {};
  }

  onMount(() => {
    void load();
    return onLive((event) => {
      if (event.type === "race.started" && event.data.challengeId === id) {
        // The reveal push beats the reload: show the text the moment everyone sees it.
        revealedText = event.data.text;
        progressRows = {};
        void load();
      } else if (event.type === "race.progress" && event.data.challengeId === id) {
        progressRows[event.data.playerId] = { player: event.data.player, typed: event.data.typed, total: event.data.total };
      } else if (
        event.type === "notification" &&
        (event.notification.kind.startsWith("challenge.") || event.notification.kind.startsWith("race."))
      ) {
        void load();
      }
    });
  });

  // Countdown ticker: runs while the race is counting down, and asks the server for the reveal
  // once the start moment (server clock) has passed.
  $effect(() => {
    if (racePhase !== "countdown") {
      waitingReveal = false;
      return;
    }
    const timer = setInterval(() => {
      nowTick = Date.now();
      if (!waitingReveal && challenge && msUntilStart(challenge, Date.now()) <= 0) {
        waitingReveal = true;
        void load();
      }
    }, 200);
    return () => clearInterval(timer);
  });

  /** Run one action; on failure show the server's domain message. */
  async function run<T extends { data: unknown; error: { value?: unknown } | null }>(call: () => Promise<T>): Promise<T["data"] | null> {
    error = null;
    busy = true;
    const result = await call();
    busy = false;
    if (result.error || !result.data) {
      error = messageForFailure(result.error);
      return null;
    }
    return result.data;
  }

  async function join() {
    const done = await run(() => api.api.challenges({ id }).join.post());
    if (!done) return;
    await load();
    toast(challenge?.entryFee ? `Joined — ${challenge.entryFee.toLocaleString("en-US")} chips went to the pot.` : "Joined — good luck.");
  }

  async function startRace() {
    const done = await run(() => api.api.admin.challenges({ id }).start.post());
    if (!done) return;
    await load();
    toast("Race started", { description: "Every racer sees the same countdown; the text reveals at the start." });
  }

  /** Throttled live progress ping; the server fans it out to every racer's board. */
  function pingProgress(typed: number) {
    if (racePhase !== "live") return;
    const t = Date.now();
    if (t - lastPing < 400) return;
    lastPing = t;
    api.api.challenges({ id }).progress.post({ typed }).then(
      () => {},
      () => {},
    );
  }

  async function submitAttempt(payload: { text: string; keystrokes: { at: number; inputType?: string; data?: string }[]; durationMs: number }) {
    const done = await run(() => api.api.challenges({ id }).attempt.post(payload));
    if (!done) return;
    await load();
    if ("won" in done && done.won) {
      toast(`You won the race — ${done.prize?.toLocaleString("en-US")} prize plus the ${done.pot?.toLocaleString("en-US")} pot`, { tone: "gold" });
    } else {
      toast(`Attempt scored ${done.score.toFixed(2)}`, { description: `${done.wpm.toFixed(1)} WPM × ${(done.accuracy * 100).toFixed(0)}% accuracy.` });
    }
  }

  async function cancelChallenge() {
    const done = await run(() => api.api.admin.challenges({ id }).cancel.post({ reason: cancelReason }));
    if (!done) return;
    cancelling = false;
    cancelReason = "";
    await load();
    toast(`Cancelled — ${done.refunded.toLocaleString("en-US")} chips refunded to ${done.entrants} ${done.entrants === 1 ? "entrant" : "entrants"}.`);
  }

  const progressList = $derived(Object.entries(progressRows).map(([playerId, row]) => ({ playerId, ...row })).sort((a, b) => b.typed - a.typed));
</script>

<a href="/challenges" class="mb-3 inline-flex min-h-11 items-center gap-1 text-sm text-muted hover:text-text">
  <ArrowLeft size={16} /> Challenges
</a>

{#if missing}
  <EmptyState message="That challenge no longer exists." />
{:else if !challenge && !error}
  <LoadingState rows={3} />
{:else if challenge}
  <PageHeading title={isRace ? "Live race" : "Challenge"} />
  <div class="mb-3 flex items-center gap-2" data-testid="challenge-headline">
    <span class={cn("rounded-full px-2 py-0.5 text-xs font-semibold", challenge.status === "settled" && challenge.winner ? "bg-gold text-bg" : "border border-border text-muted")}>
      {statusLabel(challenge)}
    </span>
    <p class="text-sm text-muted">{headline(challenge)}</p>
  </div>
  <ErrorText message={error} />

  {#if secondsLeft !== null}
    <div class="mb-4 rounded-card border border-gold bg-surface p-6 text-center" data-testid="race-countdown">
      <p class="text-sm text-muted">The text reveals in</p>
      <p class="font-display text-6xl tracking-wide text-gold">{secondsLeft}</p>
      <p class="mt-1 text-xs text-muted">The server starts everyone at the same moment.</p>
    </div>
  {/if}

  <div class="mb-4 rounded-card border border-border bg-surface p-4">
    {#if raceText === null}
      <p class="text-sm text-muted" data-testid="text-hidden">
        {#if isRace && racePhase === "lobby"}The text reveals when the admin starts the race.{:else}The text reveals at the start moment.{/if}
      </p>
    {:else}
      <p class="select-none break-words text-base leading-relaxed" lang="th">{raceText}</p>
    {/if}
  </div>

  <div class="mb-4 grid grid-cols-2 gap-3" data-testid="challenge-facts">
    <div class="rounded-card border border-border bg-surface p-4">
      <p class="text-sm text-muted">Prize</p>
      <Amount value={challenge.prize} size="lg" class="text-gold" />
    </div>
    <div class="rounded-card border border-border bg-surface p-4">
      <p class="text-sm text-muted">Pot</p>
      <Amount value={challenge.pot} size="lg" />
    </div>
    <div class="rounded-card border border-border bg-surface p-4">
      <p class="text-sm text-muted">Entry fee</p>
      {#if challenge.entryFee === 0}
        <p class="text-base">Free</p>
      {:else}
        <Amount value={challenge.entryFee} />
      {/if}
    </div>
    <div class="rounded-card border border-border bg-surface p-4">
      <p class="text-sm text-muted">{isRace ? "Racers" : "Entrants"}</p>
      <p class="text-base">{challenge.entrants}</p>
    </div>
  </div>
  <p class="mb-4 text-xs text-muted">{windowText(challenge)}</p>

  {#if challenge.winner}
    <div class="mb-4 rounded-card border border-gold bg-surface p-4" data-testid="winner-banner">
      <p class="font-display text-2xl tracking-wide text-gold">{challenge.winner} wins</p>
    </div>
  {/if}
  {#if challenge.cancelReason}
    <div class="mb-4 rounded-card border border-border bg-surface p-4">
      <p class="text-sm text-muted">Cancelled: {challenge.cancelReason}</p>
    </div>
  {/if}

  {#if isAdmin && isRace && racePhase === "lobby"}
    <Button class="mb-4 w-full" onclick={startRace} disabled={busy} data-testid="start-race">
      Start the race{challenge.entrants === 0 ? " (nobody joined yet)" : ` for ${challenge.entrants} ${challenge.entrants === 1 ? "racer" : "racers"}`}
    </Button>
  {/if}

  {#if canJoin}
    <Button class="mb-4 w-full" onclick={join} disabled={busy} data-testid="join">
      {challenge.entryFee > 0 ? `Join for ${challenge.entryFee.toLocaleString("en-US")} chips` : "Join — free entry"}
    </Button>
  {/if}

  {#if canType}
    <section class="mb-6">
      <TypingBox target={raceText!} busy={busy} onsubmit={submitAttempt} onprogress={pingProgress} />
    </section>
  {:else if isPlayer && challenge.joined && challenge.myAttempt}
    <section class="mb-6 rounded-card border border-border bg-surface p-4" data-testid="my-attempt">
      <h2 class="mb-1 text-sm font-semibold text-muted">Your attempt</h2>
      <p class="text-base">
        {challenge.myAttempt.wpm.toFixed(1)} WPM × {(challenge.myAttempt.accuracy * 100).toFixed(0)}% =
        <span class="font-semibold">{challenge.myAttempt.score.toFixed(2)}</span>
      </p>
    </section>
  {:else if isPlayer && challenge.joined && !challenge.myAttempt && (!isRace && (challenge.phase === "closed" || challenge.status !== "open"))}
    <p class="mb-6 text-sm text-muted">The window closed before you typed, so no attempt was scored.</p>
  {:else if isPlayer && challenge.joined && !challenge.myAttempt && isRace && racePhase === "countdown"}
    <p class="mb-6 text-sm text-muted" data-testid="race-get-ready">Get ready — typing opens the moment the text reveals.</p>
  {/if}

  {#if isRace && (racePhase === "live" || racePhase === "over")}
    <section aria-labelledby="progress-heading" class="mb-6">
      <h2 id="progress-heading" class="mb-3 text-sm font-semibold text-muted">Live progress</h2>
      {#if progressList.length === 0}
        <p class="text-sm text-muted">Waiting for the racers' progress…</p>
      {:else}
        <ul class="flex flex-col gap-2" data-testid="race-progress">
          {#each progressList as row (row.playerId)}
            <li class="flex items-center gap-3 rounded-card border border-border bg-surface p-3">
              <Avatar name={row.player} />
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-semibold">{row.player}</p>
                <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                  <div class="h-full bg-felt" style="width: {Math.min(100, Math.round((row.typed / Math.max(row.total, 1)) * 100))}%"></div>
                </div>
              </div>
              <p class="text-sm text-muted">{row.typed}/{row.total}</p>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}

  {#if challenge.attempts.length > 0}
    <section aria-labelledby="results-heading" class="mb-6">
      <h2 id="results-heading" class="mb-3 text-sm font-semibold text-muted">Results</h2>
      <ul class="flex flex-col gap-2" data-testid="results">
        {#each challenge.attempts as attempt (attempt.id)}
          <li class="flex items-center gap-3 rounded-card border border-border bg-surface p-3" class:border-gold={attempt.rank === 1 && challenge?.winner !== null}>
            <span class="w-6 text-center text-sm text-muted">{attempt.rank}</span>
            <Avatar name={attempt.player} />
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold">{attempt.player}</p>
              <p class="text-xs text-muted">{attempt.wpm.toFixed(1)} WPM · {(attempt.accuracy * 100).toFixed(0)}% accurate</p>
            </div>
            <p class="text-sm font-semibold" class:text-gold={attempt.rank === 1}>{attempt.score.toFixed(2)}</p>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if isAdmin && challenge.status === "open"}
    <section class="mb-6 rounded-card border border-border bg-surface p-4">
      <h2 class="mb-2 text-sm font-semibold text-muted">Cancel this {isRace ? "race" : "challenge"}</h2>
      {#if cancelling}
        <form
          class="flex flex-col gap-3"
          onsubmit={(e) => {
            e.preventDefault();
            void cancelChallenge();
          }}
        >
          <Field label="Reason (required)" error={error}>
            <Input bind:value={cancelReason} placeholder="Why is it cancelled?" data-testid="cancel-reason" />
          </Field>
          <div class="flex gap-3">
            <Button type="submit" variant="destructive" disabled={busy}>Refund everyone and cancel</Button>
            <Button type="button" variant="ghost" onclick={() => (cancelling = false)}>Keep it</Button>
          </div>
        </form>
      {:else}
        <Button variant="secondary" onclick={() => (cancelling = true)} data-testid="cancel-open">Cancel {isRace ? "race" : "challenge"}</Button>
      {/if}
    </section>
  {/if}

  {#if challenge.admin}
    <section aria-labelledby="admin-attempts-heading">
      <h2 id="admin-attempts-heading" class="mb-3 text-sm font-semibold text-muted">Attempts and keystrokes (admin)</h2>
      {#if challenge.admin.attempts.length === 0}
        <EmptyState message="No attempts were recorded." />
      {:else}
        <ul class="flex flex-col gap-3" data-testid="admin-attempts">
          {#each challenge.admin.attempts as attempt (attempt.id)}
            <li class="rounded-card border border-border bg-surface p-4">
              <div class="flex items-center justify-between gap-3">
                <p class="text-sm font-semibold">{attempt.rank}. {attempt.player}</p>
                <p class="text-sm text-muted">{attempt.wpm.toFixed(1)} WPM · {(attempt.accuracy * 100).toFixed(0)}% · {attempt.score.toFixed(2)}</p>
              </div>
              <p class="mt-1 text-xs text-muted">{attempt.keystrokes.length} keystrokes over {(attempt.durationMs / 1000).toFixed(1)}s · {whenBangkok(attempt.submittedAt)}</p>
              <p class="mt-1 break-words text-sm" lang="th">“{attempt.text}”</p>
              <details class="mt-2">
                <summary class="cursor-pointer text-sm text-muted">Keystroke timings</summary>
                <ol class="mt-2 flex flex-col gap-0.5 font-mono text-xs text-muted">
                  {#each attempt.keystrokes as k, i (i)}
                    <li>{k.at} ms · {k.inputType ?? "?"} {k.data ? `· “${k.data}”` : ""}</li>
                  {/each}
                </ol>
              </details>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
{/if}
