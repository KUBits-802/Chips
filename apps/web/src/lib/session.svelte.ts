export type Me = {
  id: string | number;
  username: string;
  role: "player" | "admin";
  status: "pending" | "active" | "rejected" | "frozen";
};

/** The signed-in account, filled by the `(app)` layout. Pages under `(app)` can rely on it being set. */
export const session = $state<{ me: Me | null }>({ me: null });
