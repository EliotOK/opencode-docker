# Cross-Harness Memory Evolution Proposal (OpenCode + Antigravity `agy`)

Status: **Phases 1–3 implemented**. Phase 1 was verified on host. Topic cards and atomic multi-section `update` are available through OpenCode, CLI and MCP; existing SQLite schemas are unchanged. Deploy the updated code to devices and relay runners before creating topic cards (older sync engines reject topic filenames). Phases 4–5 remain proposals.

## Design invariants (preserve existing `/opt/oc-docker` architecture)

- **SQLite remains the sole runtime source of truth**: `.memory-db/shared.sqlite` and `.memory-db/private.sqlite` stay authoritative, with existing `PRAGMA user_version = 2`, causal-DAG `SyncPrototype` operations, stable `sync_sections`, tombstones, and local relay commands (`sync-relay-init`, `sync-bootstrap`, `sync-push`, `sync-pull`, `conflicts`, `resolve`) untouched.
- **Zero external dependencies in `config/chat/memory-plugin/`**: keep the OpenCode V2 plugin dependency-free (`{ id, setup(ctx) }`) and keep MCP dependencies isolated in `config/chat/memory-mcp/` (`@modelcontextprotocol/server@2.4.0`, `zod/v4`).
- **Scope and consent boundaries stay strict**: OpenCode uses execution-context agent identity (`serious`, `casual`, `build`, `plan`, `temp`); external CLI/MCP retains caller-selected spaces with `shared` as the fail-safe default and explicit `scope` on writes when `both` is enabled.

## Audited gaps in the current implementation

1. **Cold-start amnesia in `agy`** *(resolved in Phase 1)*: `mcp_config.json` alone registers tools without injecting startup context when working outside `/opt/oc-docker`.
2. **Document taxonomy limited to `MEMORY.md` and `YYYY-MM-DD-<topic>.md`** (`format.js:5,19`, `store.js:40-47`): durable structured reference docs (wardrobe/sizing specs, checklists, long-lived artifacts) currently crowd `MEMORY.md` (~39 headings) or remain stranded in ephemeral session folders.
3. **Single-section update per call** (`store.js:317-343`, `server.js:23`): although SQLite v2 already compiles disjoint section edits into `section` operations, callers updating summary + multiple sections must perform serial round-trips due to whole-file `expectedRevision` checks.
4. **Linear full-table scan and AND-only literal search** (`store.js:220-238`): `search()` decodes every document into JS memory on each call and checks `terms.every(term => lower.includes(term))` without relevance ranking, alias matching, or graceful fallback when synonyms differ.
5. **Consolidation & cross-device transport**: periodic distillation of `session` records into long-term/topic docs is fully manual; cross-machine (Windows/Ubuntu) sync awaits encrypted transport beyond the local plaintext relay.

---

## Phased implementation plan

### Phase 1: `agy` `SessionStart` preload hook *(Implemented)*

- **Files**: `config/chat/memory-plugin/agy-hook.js`, `config/chat/memory-plugin/cli.js`, `tests/memory-cli.test.js`, `~/.gemini/config/hooks.json`.
- **Behavior**: `memory.sh hook-agy-session-start --root <abs> [--space shared|private|both] [--limit N]` calls `store.recall()` read-only (never initializes absent databases) and emits valid Antigravity `SessionStart` hook JSON (`{"injectSteps":[{"systemMessage":{"systemMessage":"<workspace_memory_boot ...>..."}}]}` or `{"injectSteps":[]}` when empty), bounded to 8000 characters by default.
- **Verification**:
  ```bash
  bun test tests/memory-cli.test.js
  ```

---

### Phase 2: First-class durable topic cards (`topic-<slug>.md`)

Promote long-lived structured artifacts and reference sheets out of monolithic `MEMORY.md` without changing SQLite schema `user_version = 2`.

- **Why schema v2 needs no migration**: `sync_seed.name` stores any validated logical filename per space, `SyncPrototype` replicates `create` / `section` / `full` / `delete` for any document ID, and `format.js` already preserves extra YAML metadata keys.
- **Changes**:
  - `config/chat/memory-plugin/format.js`:
    - Export `TOPIC_FILENAME = /^topic-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;` (flat naming without subdirectories, preserving `sqlite.js:location()` and `store.js:relative()` safety checks; logical paths `.sessions/topic-<slug>.md` and `.sessions/casual/topic-<slug>.md`).
    - Expand valid `metadata.type` to `["session", "long_term", "topic"]`.
    - Validate optional string-array fields `aliases` and `tags` when present.
  - `config/chat/memory-plugin/store.js` & `sqlite.js`:
    - Accept `TOPIC_FILENAME` in `relative()`, `names()`, `read()`, `update()`, `delete()`, `import`, and `export`. Keep `MEMORY.md` and `INDEX.md` protected from deletion.
    - Add `upsertTopic(agent, { slug, title, summary, aliases, tags, content, expectedRevision, scope, share })`: creates `topic-<slug>.md` with a stable ID when absent (requiring `expectedRevision` to be omitted), or updates an existing topic when `expectedRevision` matches.
    - Extend `recall()` output per space with a compact `topics: [{ name, title, summary, aliases, updated_at }]` array (and include it in `agy-hook.js` boot output) so models discover durable topic cards on Turn 1 and load them on demand via `memory_read`.
  - `config/chat/memory-plugin/index.js`, `cli.js`, `config/chat/memory-mcp/server.js`:
    - Accept `TOPIC_FILENAME` in `read`, `update`, `delete`.
    - Register `memory_topic_upsert` under identical scope/read-only/consent guards.
- **Acceptance criteria**:
  - Creating, reading (full and `--section`), updating, deleting (v2 tombstone), exporting, and importing `topic-*.md` pass unit tests.
  - Two v2 replicas editing disjoint sections of the same `topic-*.md` merge conflict-free across the local relay.

---

### Phase 3: Single-transaction multi-section batch update

Eliminate serial round-trips when updating summary + multiple sections in one document while preserving causal-DAG section semantics.

- **Changes**:
  - Extend `store.update()` (or add `memory_batch_update` across plugin/CLI/MCP) to accept `edits: [{ section, content }, ...]` (mutually exclusive with single `section` / whole-body `content`).
  - Inside one `locked(space)` `BEGIN IMMEDIATE` transaction:
    1. Verify whole-file `expectedRevision` once.
    2. Validate all target headings exist uniquely and their `[start, end)` spans are strictly disjoint (reject overlapping ancestor/descendant pairs before mutating).
    3. Apply each section edit sequentially through `replaceSection` and `sync.prepareSectionUpdate` (falling back atomically if structural/v1), committing all operations together and returning the final `revision` and updated section list.
- **Acceptance criteria**:
  - Multi-section update produces valid v2 section operations that replicate cleanly over local relay.
  - Any stale `expectedRevision`, missing heading, or overlapping parent/child section rolls back the entire transaction with zero partial writes.

---

### Phase 4: Disposable derived search sidecar (FTS5 `trigram` + aliases + optional vector RRF)

Upgrade search quality and scaling while keeping primary databases and relay snapshots byte-for-byte unaffected.

- **Architecture**:
  - Store derived search indexes in a separate disposable sidecar `.memory-db/<space>.search.sqlite` (mode `0600`, automatically ignored by `.gitignore` and never included in `sync-relay-init` / `sync-bootstrap` snapshots).
  - Lazily reconcile `(id, revision)` from primary `rows(db)` into the sidecar before serving `search()`; deleting the sidecar simply triggers a clean `< 30ms` rebuild on the next query.
- **Query pipeline**:
  - **FTS5 `trigram` table** indexing `title`, `topic`, `aliases`, `tags`, `summary`, and `body` for native CJK 3+ character substring matching and BM25 ranking without external tokenizers.
  - **Short-term path (< 3 chars, e.g., `"眉"`, `"正畸"`)**: weighted literal substring match (`title`/`aliases` 3x, `summary` 2x, `body` 1x) so short CJK queries never miss.
  - **Exact-first with ranked fallback**: preserve exact all-term AND matches first (100% compatible with existing search tests); when strict AND returns 0 results for multi-term queries, optionally return ranked OR/alias matches marked `matchMode: "ranked_fallback"`.
  - **Optional dense vector channel (opt-in via env/config)**: store per-section Float32 embeddings in the sidecar and fuse lexical + cosine similarity ranks via Reciprocal Rank Fusion ($k = 60$) in JS memory (< 3ms for hundreds of chunks, zero native `sqlite-vec` build overhead).
- **Acceptance criteria**:
  - All existing `search` tests pass unchanged; new tests verify CJK 2-char, 3-char, alias match, BM25 ordering, and transparent rebuild after deleting `.search.sqlite`.

---

### Phase 5 (Optional): Consolidation queue & encrypted operation-batch sync

- **Read-only consolidation helper (`memory.sh consolidation-queue`)**: lists `session` records created after the last long-term update (plus any `topic-*` cards past an optional `review_after` date) as structured JSON for a portable OpenCode/`agy` consolidation skill or `/schedule` task. All actual edits still flow through audited `memory_batch_update` / `memory_topic_upsert`.
- **Cross-machine transition sync (`sync-pack` / `sync-unpack`)**: prior to deploying the deferred Cloudflare Worker/D1 relay, optionally wrap `SyncPrototype` pending operation batches in `age`-encrypted files for manual Git transfer between Windows and Ubuntu, reusing existing causal-DAG replay without falling back to raw Markdown merges.

## Verification suite

Run after each phase:

```bash
uv run --no-project --with pytest pytest tests -q
bun test tests/memory-plugin.test.js tests/memory-cli.test.js tests/memory-sqlite.test.js tests/memory-transfer.test.js tests/memory-sync.test.js tests/memory-local-sync.test.js
bun test ./config/chat/memory-mcp/server.test.js
sh -n memory.sh memory-mcp.sh
```
