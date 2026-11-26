import { parseArgs } from "node:util";
import { createMemoryStore } from "../config/chat/memory-plugin/backend.js";
import { decode, legacyMetadata, RECORD_FILENAME } from "../config/chat/memory-plugin/format.js";

const DEFAULT_PORT = 14097;
const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function startMemoryWeb({ root, scope = "shared", port = DEFAULT_PORT }) {
  if (!["shared", "private", "both"].includes(scope)) throw new Error("Choose --space shared, private or both.");
  const spaces = scope === "both" ? ["shared", "private"] : [scope];
  const store = createMemoryStore(root);
  return Bun.serve({ hostname: "127.0.0.1", port, async fetch(req, server) {
    if (![ `127.0.0.1:${server.port}`, `localhost:${server.port}` ].includes(req.headers.get("host"))) return new Response(null, { status: 403, headers });
    if (req.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
    const { pathname } = new URL(req.url);
    if (pathname !== "/api/library") {
      if (pathname !== "/" && !/^\/assets\/[\w-]+\.(js|css)$/.test(pathname)) return new Response(null, { status: 404, headers });
      const file = Bun.file(`${import.meta.dir}/dist${pathname === "/" ? "/index.html" : pathname}`);
      if (!await file.exists()) return new Response(null, { status: 404, headers });
      return new Response(file, { headers });
    }
    try {
      const docs = (await Promise.all(spaces.map(space => store.connection(space, db => store.rows(db)
        .filter(r => r.name === "MEMORY.md" || RECORD_FILENAME.test(r.name))
        .map(({ name, raw }) => {
          const { metadata, body } = decode(raw);
          const m = metadata ?? legacyMetadata(space, name, body);
          return { space, name, body, type: m.type, title: m.title || (m.type === "session" ? m.summary : m.topic),
            summary: m.summary, date: m.date, updated: m.updated_at, keywords: [...(m.tags ?? []), ...(m.aliases ?? [])] };
        }))))).flat();
      docs.sort((a,b) => b.date.localeCompare(a.date) || b.updated.localeCompare(a.updated));
      return Response.json({ scope, docs }, { headers });
    } catch {
      return new Response("记忆库读取失败", { status: 500, headers });
    }
  } });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { root: { type: "string" }, space: { type: "string" }, port: { type: "string" } } });
  const port = Number(values.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid --port.");
  const server = startMemoryWeb({ root: values.root ?? process.env.MEMORY_ROOT, scope: values.space, port });
  console.log(`Memory Web UI: ${server.url} (${values.space ?? "shared"}, read-only)`);
}
