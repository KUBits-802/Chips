<script lang="ts">
  import { scoreAttempt } from "@chips/core";
  import { Button, ErrorText } from "#lib/ui/index.ts";
  import { cn } from "#lib/ui/cn.ts";

  /**
   * The typing box for one Attempt. Paste (and drag-drop) is blocked — the words must be typed.
   * Every `beforeinput` is recorded as {at, inputType, data} with `at` the millisecond offset
   * from the first keystroke; the server re-scores the text, these timings are the evidence.
   * The clock starts at the first keystroke, so reading the text costs nothing.
   */
  let {
    target,
    busy = false,
    onsubmit,
    onprogress,
  }: {
    target: string;
    busy?: boolean;
    onsubmit: (payload: { text: string; keystrokes: { at: number; inputType?: string; data?: string }[]; durationMs: number }) => void;
    /** Optional live progress hook (a Live race pings the server with the typed count). */
    onprogress?: (typed: number) => void;
  } = $props();

  let typed = $state("");
  let keystrokes = $state<{ at: number; inputType?: string; data?: string }[]>([]);
  let startedAt = $state<number | null>(null);
  let elapsed = $state(0);
  let blocked = $state(false);
  let error = $state<string | null>(null);

  // Live preview clock: ticks while the player types so the WPM moves.
  $effect(() => {
    if (startedAt === null) return;
    const id = setInterval(() => (elapsed = Date.now() - startedAt!), 200);
    return () => clearInterval(id);
  });

  // Report progress upward (e.g. a Live race pings the server); nothing to report before typing.
  $effect(() => {
    onprogress?.(Array.from(typed).length);
  });

  const durationMs = $derived(startedAt === null ? 0 : Math.max(busy ? elapsed : Date.now() - startedAt, startedAt === null ? 0 : 1));
  const live = $derived(scoreAttempt({ target, attemptText: typed, durationMs: Math.max(durationMs, 1) }));
  const total = $derived(Array.from(target).length);
  const done = $derived(Array.from(typed).length >= total);

  function record(event: InputEvent) {
    blocked = false;
    const at = startedAt ?? 0;
    if (startedAt === null) startedAt = Date.now();
    keystrokes.push({
      at,
      ...(event.inputType ? { inputType: event.inputType } : {}),
      ...(event.data ? { data: event.data } : {}),
    });
  }

  function blockPaste(event: ClipboardEvent) {
    event.preventDefault();
    blocked = true;
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    if (typed.length === 0 || startedAt === null) {
      error = "Type at least something first.";
      return;
    }
    onsubmit({
      text: typed,
      keystrokes: [...keystrokes],
      durationMs: Math.max(Date.now() - startedAt, 1),
    });
  }
</script>

<form class="flex flex-col gap-3" onsubmit={submit} data-testid="typing-box">
  <div class="rounded-card border border-border bg-surface-2 p-4">
    <p class="mb-2 text-sm text-muted">Type this text exactly. Paste is blocked.</p>
    <p class="select-none break-words font-display text-xl leading-relaxed" lang="th">{target}</p>
  </div>

  <textarea
    bind:value={typed}
    onbeforeinput={record}
    onpaste={blockPaste}
    ondrop={(e) => {
      e.preventDefault();
      blocked = true;
    }}
    rows={4}
    autocapitalize="off"
    autocomplete="off"
    autocorrect="off"
    spellcheck="false"
    lang="th"
    disabled={busy}
    placeholder="Start typing — the clock starts with your first keystroke"
    class="w-full rounded-control border border-border bg-surface-2 p-3 text-base text-text focus-visible:border-felt disabled:opacity-50"
    data-testid="typing-input"
  ></textarea>

  {#if blocked}
    <p role="alert" class="text-sm text-red">Paste is blocked in challenges. Type the text.</p>
  {/if}

  <div class="flex items-center justify-between gap-3" data-testid="live-score">
    <p class="text-sm text-muted">
      {live.matched}/{total} code points
      {#if startedAt !== null}
        · {(live.wpm).toFixed(1)} WPM · {(live.accuracy * 100).toFixed(0)}% accuracy
      {/if}
    </p>
    {#if done}
      <p class={cn("text-sm font-semibold", live.accuracy === 1 ? "text-gold" : "text-muted")}>
        {live.accuracy === 1 ? "Perfect so far" : "Check the red marks before submitting"}
      </p>
    {/if}
  </div>

  <ErrorText message={error} />
  <Button type="submit" disabled={busy || typed.length === 0 || startedAt === null}>Submit attempt</Button>
</form>
