export type ToastTone = "default" | "error" | "gold";

export type ToastItem = {
  id: number;
  tone: ToastTone;
  title: string;
  description?: string;
};

let nextId = 0;

/** Toast queue. Every non-celebration event gets a plain toast; `gold` is for celebrations. */
export const toasts = $state<{ items: ToastItem[] }>({ items: [] });

export const dismissToast = (id: number): void => {
  toasts.items = toasts.items.filter((t) => t.id !== id);
};

export const toast = (
  title: string,
  options: { description?: string; tone?: ToastTone; ms?: number } = {},
): void => {
  const id = nextId++;
  const item: ToastItem = { id, tone: options.tone ?? "default", title };
  if (options.description) item.description = options.description;
  toasts.items = [...toasts.items, item];
  setTimeout(() => dismissToast(id), options.ms ?? 4000);
};
