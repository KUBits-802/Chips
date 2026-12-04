import adapter from "@sveltejs/adapter-static";
import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({
      // SPA mode: every route falls back to index.html, Elysia serves the output.
      adapter: adapter({ pages: "build", assets: "build", fallback: "index.html" }),
    }),
  ],
  // `bun run dev:api` on :3000, `bun run dev:web` on :5173.
  server: { proxy: { "/api": "http://127.0.0.1:3000" } },
});
