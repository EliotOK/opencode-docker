# Task memory for DeepSeek Harness

Continue tasks in a fresh DSH session using the same SQLite memory store as
OpenCode and the local CLI. The model decides where a topic begins and ends,
writes a concise handoff or updates one durable task card, and recalls details
on demand. The card is independent of DSH context compression. Its Markdown
body and YAML metadata remain compatible with the store’s CLI and exports.

## Setup

This Host-only bundle targets DSH `0.2.2-rc.5` with the `tools`, `systemPrompt`,
`planMode`, and `sessionQuery` services. On the DSH Host, keep a checkout of this
repository and make Bun (with built-in YAML support) available on the Host’s
`PATH`. The bundle calls the executable `memory.sh` in that checkout; it does
not embed a copy of the storage implementation.

1. In **Plugins → Add plugin**, choose the absolute path to this
   `dsh-task-memory` directory. The bundle ships with an empty configuration,
   which registers no tools and opens no memory. For agent-managed installation,
   use `plugin_manager`ʼs `install_bundle` with the same directory.
2. Supply a Loader override for row `opencode-docker-task-memory` in the target
   profile. For a CLI-managed profile you can supply it with `--patch /absolute/path/to/memory.yml`.
   Use a Desktop-supported profile configuration route for the Desktop profile;
   a CLI overlay applies only to the profile launched with that overlay. This
   bundle does not provide a configuration screen.
3. In a new session with a mapped preset and the configured working directory,
   ask in Chat to recall a task. To try writing, use a dedicated test memory root
   and a disposable conversation first.

```yaml
- id: opencode-docker-task-memory
  config:
    workspace: /absolute/path/to/dsh-session-workspace
    memoryRoot: /absolute/path/to/task-memory-data
    memoryCli: /absolute/path/to/opencode-docker-memory/memory.sh
    modeByPreset:
      my-review-preset: plan
      my-project-preset: build
      my-personal-preset: casual
```

Replace the example keys with actual **DSH preset IDs**; leaving a preset
unmapped isolates it from memory. `workspace` must exactly match the DSH session’s
recorded working directory. `memoryRoot` must be an existing, canonical, absolute
symlink-free directory. Use a directory outside the Git checkout for real data.
Read calls leave empty roots untouched. The first write can create a SQLite v1
space; reading or writing an existing space never imports or upgrades it. To
share an existing store, explicitly choose its root and use matching revisions
of this repository for every writer. Keep a backup before any separate migration
or upgrade.

| Configured mode | Recall, search, read | Record and topic upsert |
| --- | --- | --- |
| `serious`, `build` | Shared | Shared |
| `casual` | Both by default | Private |
| `plan` or active/pending DSH plan mode in an allowed session | Shared | — |
| `temp`, unmapped presets, other working directories, subagent sessions | — | — |

These restrictions apply to the bundle’s tools. The host account, a shell with
filesystem access, and other tools or plugins have their own permissions. Use
separate sessions for mode changes that must not inherit earlier context. The
shared space is visible to all shared readers of the configured root; only map
presets and choose a root appropriate for that audience. This bundle has no
shared-write override from casual mode and exposes no administrative commands.

## Use

- **Recall → search → read.** The prompt suggests one startup navigation call
  and targeted search and reads as needed. Stored material reaches the model
  through requested tool results rather than automatic database injection. Search
  is case-insensitive literal AND over whitespace-separated terms. Read by exact
  name and space; use `section` for an exact heading and `nextOffset` to page.
- **Keep one card as the task changes.** Use `dsh_memory_topic_upsert` with a
  stable slug and the latest goal in the summary. For example, replace “install
  Microsoft Office” with “remove Microsoft Office, keep WPS” in the current
  section, and mark the old wording **superseded** under history. Keeping the
  original terms there lets the earlier query find the same card. Read all
  whole-body pages at one revision before replacing the card; pass the full
  `expectedRevision`, and reread and merge if it changed.
- **Keep evidence with decisions.** Use `dsh_memory_evidence` to find original
  text user messages in the active session, or to verify an exact source by
  session ID and raw event `seq` in an authorized workspace and space. A write
  requires 1–4 distinct current-session source sequences. The adapter appends
  a provenance pointer with the session ID, call IDs and event positions. Keep
  prior relevant pointers in the superseded history. Original message text stays
  in DSH; the adapter does not copy it into the store automatically. If a log is
  deleted or otherwise unavailable, its pointer may no longer be verifiable.
- **Record useful handoffs.** `dsh_memory_record` saves a dated Markdown
  record with verified source pointers. Use it for concluded or paused topics
  rather than for every reply. The model follows the user’s instructions about
  whether to recall or record. Leave out secrets and sensitive details that are
  unnecessary for continuation.

The Host reads the local SQLite store and authorized DSH logs. Text returned to
an agent is subject to that session’s model provider and DSH transcript policies.
Disabling the plugin hides the tools and leaves saved data in place.

## Developer check

From the repository root, run `bun test tests/dsh-task-memory.test.js` to exercise
DSH service fixtures against a disposable SQLite store via the real `memory.sh`.
The test requires neither a model request nor a change to a DSH profile.
