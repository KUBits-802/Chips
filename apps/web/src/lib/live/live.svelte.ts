import type { LiveEvent, NotificationView } from "@chips/api";
import { api } from "#lib/api.ts";
import { toast } from "#lib/ui/index.ts";
import { describeNotification } from "./describe.ts";

/**
 * The live connection. `connectLive()` once after sign-in (the `(app)` layout does it), `disconnectLive()` on sign-out.
 *
 * Reading:  `live.unread`, `live.notifications` (reactive state, newest first).
 * Reacting: `onLive(handler)` calls `handler(event)` for every event (hello, balance, notification, feed)
 *           and returns the function that unsubscribes. Use it from `onMount` and return the unsubscribe.
 * The socket reconnects by itself. Each (re)connect starts with a `hello` read from Postgres, so a page that
 * handles `hello` and `balance` the same way is correct after any gap.
 */
export const live = $state<{ connected: boolean; unread: number; notifications: NotificationView[] }>({
  connected: false,
  unread: 0,
  notifications: [],
});

const handlers = new Set<(event: LiveEvent) => void>();

export const onLive = (handler: (event: LiveEvent) => void): (() => void) => {
  handlers.add(handler);
  return () => handlers.delete(handler);
};

export const loadNotifications = async (): Promise<void> => {
  const { data } = await api.api.notifications.get({ query: { limit: 30 } });
  if (!data) return;
  live.notifications = data.notifications as NotificationView[];
  live.unread = data.unread;
};

/** Mark all read on the server and here. */
export const markAllRead = async (): Promise<void> => {
  const { data } = await api.api.notifications.read.post({});
  live.notifications = live.notifications.map((n) => ({ ...n, read: true }));
  live.unread = data?.unread ?? 0;
};

const handle = (event: LiveEvent): void => {
  if (event.type === "hello") {
    live.unread = event.unread;
    void loadNotifications();
  } else if (event.type === "notification") {
    const n = event.notification;
    live.notifications = [n, ...live.notifications.filter((x) => x.id !== n.id)].slice(0, 30);
    live.unread += 1;
    const words = describeNotification(n);
    toast(words.title, { tone: words.tone, ...(words.detail ? { description: words.detail } : {}) });
  }
  for (const h of handlers) h(event);
};

let socket: WebSocket | null = null;
let wanted = false;
let retry: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;

const open = (): void => {
  const url = new URL("/api/live", location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url);
  socket = ws;
  ws.onopen = () => {
    attempt = 0;
    live.connected = true;
  };
  ws.onmessage = (m) => handle(JSON.parse(String(m.data)) as LiveEvent);
  ws.onclose = () => {
    if (socket === ws) socket = null;
    live.connected = false;
    if (!wanted) return;
    // Back off 1s, 2s, 4s ... up to 15s.
    retry = setTimeout(open, Math.min(15000, 1000 * 2 ** attempt++));
  };
};

export const connectLive = (): void => {
  if (wanted) return;
  wanted = true;
  open();
};

export const disconnectLive = (): void => {
  wanted = false;
  if (retry) clearTimeout(retry);
  retry = null;
  socket?.close();
  socket = null;
  live.connected = false;
  live.unread = 0;
  live.notifications = [];
};
