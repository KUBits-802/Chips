import { treaty } from "@elysiajs/eden";
import type { App } from "@chips/api";

// Same origin in production (Elysia serves the SPA) and via the Vite proxy in dev.
export const api = treaty<App>(location.origin);
