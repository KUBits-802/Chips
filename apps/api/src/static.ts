import { join, normalize } from "node:path";

/** Serve a built asset, or index.html for client-side routes. Unknown /api paths are 404. */
export const serveSpa = async (root: string, request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/")) return Response.json({ error: "not_found" }, { status: 404 });

  const requested = normalize(join(root, decodeURIComponent(pathname)));
  if (requested.startsWith(root)) {
    const file = Bun.file(requested);
    if (pathname !== "/" && (await file.exists())) return new Response(file);
  }
  const index = Bun.file(join(root, "index.html"));
  return (await index.exists()) ? new Response(index) : new Response("Web app not built", { status: 503 });
};
