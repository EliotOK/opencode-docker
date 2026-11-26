import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createMemoryStore } from "../config/chat/memory-plugin/backend.js";
import { startMemoryWeb } from "../memory-web/server.js";
import { upgradeSync } from "../config/chat/memory-plugin/upgrade.js";

test("read-only web API exposes only visible documents in its configured space", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "memory-web-"));
  const server = startMemoryWeb({ root, port: 0 });
  const get = (query, opts) => fetch(new URL(query, server.url), opts);
  try {
    expect(await (await get("/api/library")).json()).toEqual({ scope: "shared", docs: [] });
    expect(await readdir(root)).toEqual([]);
    const store = createMemoryStore(root);
    const input = { slug: "packing", title: "<script>packing</script>", summary: "Checklist", tags: ["travel"], content: "## Items\n帐篷" };
    const shared = await store.topic_upsert("build", input);
    await store.topic_upsert("casual", { ...input, summary: "private-only" });
    const lib = await (await get("/api/library?space=private")).json();
    expect(lib.scope).toBe("shared");
    expect(lib.docs).toHaveLength(1);
    expect(lib.docs[0]).toMatchObject({ title: input.title, keywords: input.tags, body: input.content + "\n" });
    const combined = startMemoryWeb({ root, scope: "both", port: 0 });
    try {
      const both = await (await fetch(new URL("/api/library", combined.url))).json();
      expect(both.scope).toBe("both");
      expect(both.docs.map(d => [d.space, d.name, d.summary]).sort()).toEqual([
        ["private", shared.name, "private-only"], ["shared", shared.name, input.summary],
      ]);
    } finally { await combined.stop(true); }
    expect((await get("/server.js")).status).toBe(404);
    expect((await get("/", { method: "POST" })).status).toBe(405);
    expect((await get("/", { headers: { host: "example.org" } })).status).toBe(403);
    await upgradeSync({ root, scope: "shared" });
    await store.delete("build", { name: shared.name, expectedRevision: shared.revision });
    expect((await (await get("/api/library")).json()).docs).toEqual([]);
  } finally { await server.stop(true); await rm(root, { recursive: true, force: true }); }
});
