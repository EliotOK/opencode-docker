---
name: opencode-subagent
description: >-
  Delegate research, planning, code review, shell work, or implementation tasks
  from Antigravity CLI (`agy`) to GPT models via the local OpenCode server
  running in the same container (`opencode run`). Use when the user asks to
  dispatch work to GPT / OpenCode subagents or get a second opinion from GPT.
---

# In-Container OpenCode Subagent Dispatch

Use this skill when `agy` runs inside an `opencode-docker` container and delegates scoped subagent tasks directly to the live `opencode serve` instance in the same container (no `docker exec` needed).

## Core Helper Script

Always prefer running [dispatch.sh](./scripts/dispatch.sh) rather than hand-assembling `opencode run` flags. It connects to `http://127.0.0.1:${OPENCODE_PORT:-4096}`, passes multi-line prompts safely over stdin, sets `--archived` so TUI session lists stay clean, and parses the NDJSON output to return `session_id`, tools used, token counts, and final text. Pass `--json` to emit a single structured JSON summary (`ok`, `exit_code`, `agent`, `model`, `session_id`, `text`, `tools_used`, `tokens`, `errors`, `raw_output`) on stdout.

```bash
"$HOME/.gemini/config/skills/opencode-subagent/scripts/dispatch.sh" \
  -a general --auto --json \
  "Inspect the test failures in tests/ and summarize root causes."
```

## Agent & Model Selection

| Goal | Recommended `--agent` | Model Behavior | Pass `--auto`? |
| :--- | :--- | :--- | :--- |
| General shell / script / mixed execution without specialist prompt overhead | `general` | Uses OpenCode's configured default unless `-m` is explicitly passed | Yes (for non-allowlisted `shell`/edit commands; `deny` rules still hold) |
| Read-only codebase investigation / fact finding (when project defines it) | `investigator` | Uses agent's configured model unless `-m` is passed | Only if read prompts block |
| Architecture plan, tradeoff review, independent verification | `decision-maker` | Uses agent's configured model unless `-m` is passed | No |
| Concrete code edits & focused verification | `actor` | Uses agent's configured model unless `-m` is passed | Yes (when edits/tests are authorized) |
| Explicit model override (when requested by the user) | any agent + `-m <provider/model[#variant]>` | Uses the explicitly specified model | Only if needed |

Notes:
- `dispatch.sh` does **not** inject a fallback `--model`. Rely on OpenCode's configured default/agent model, or pass `-m <provider/model[#variant]>` when the user specifies a model.
- Override the server URL with `--server <url>` or pass `--standalone` if no local `opencode serve` is running.

## Multi-Turn Follow-Ups & Multi-Line Prompts

1. **Continue a subagent session**: reuse the returned `session_id` with `-s` (optionally `--fork` to branch):
   ```bash
   "$HOME/.gemini/config/skills/opencode-subagent/scripts/dispatch.sh" \
     -s ses_xxx \
     "Double-check the edge case when the input list is empty."
   ```
2. **Multi-line briefs**: pipe via heredoc so quotes and backticks stay intact:
   ```bash
   "$HOME/.gemini/config/skills/opencode-subagent/scripts/dispatch.sh" -a general --auto <<'EOF'
   Objective: ...
   Scope: ...
   Acceptance criteria: ...
   EOF
   ```
3. **Async execution**: for longer research, edits, or test runs, invoke `run_command` with a short `WaitMsBeforeAsync` (e.g., `1000`) and a generous `NotificationTimeoutSeconds` (e.g., `180`–`300`) instead of polling.

## Guardrails

- **Respect workspace boundaries**: never ask the OpenCode subagent to inspect paths denied by project rules or `opencode.json` (such as `data/`). `--auto` never overrides explicit `deny` rules.
- **Avoid recursive delegation**: instruct subagents not to spawn further nested `agy` or `opencode` runs unless explicitly requested.
- **Verify delegated work**: inspect diffs or key outputs before reporting completion to the user.

## Validation

Run a fast read-only smoke test inside the container:
```bash
"$HOME/.gemini/config/skills/opencode-subagent/scripts/dispatch.sh" \
  -a general -m openai/gpt-6.2-sol-fast \
  "Reply with exactly: READY"
```
Verify exit code `0`, a non-empty `session_id`, and `READY` in the output.
