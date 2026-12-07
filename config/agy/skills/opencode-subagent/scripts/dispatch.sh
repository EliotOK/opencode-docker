#!/usr/bin/env bash
set -euo pipefail

AGENT=""
MODEL=""
SESSION=""
TITLE=""
PROMPT_FILE=""
SERVER_URL=""
FORK=0
AUTO=0
STANDALONE=0
RAW=0
JSON_OUT=0
ARCHIVE=1
ATTACH_FILES=()
PROMPT_ARGS=()

usage() {
  cat <<'EOF'
Usage: dispatch.sh [options] [--] [prompt...]

Delegate a scoped task from Antigravity CLI (`agy`) to the local OpenCode
server running in the same container via `opencode run`.
Reads prompt from positional args, --prompt-file, or stdin.

Options:
  -a, --agent <name>       OpenCode agent (e.g., general, investigator, decision-maker, actor, build)
  -m, --model <slug>       Model override (e.g., openai/gpt-6.2-sol#high, openai/gpt-6.2-astra-fast)
  -s, --session <id>       Continue an existing OpenCode session ID
      --fork               Fork the session when used with --session
      --title <text>       Optional session title
  -f, --file <path>        File path to attach (repeatable)
  -p, --prompt-file <path> File containing the prompt text
      --auto               Auto-approve non-denied permissions (honors opencode.json deny rules)
      --server <url>       OpenCode server URL (default: http://127.0.0.1:${OPENCODE_PORT:-4096})
      --standalone         Use a private OpenCode server instead of connecting to --server
      --no-archive         Do not pass --archived (show session in TUI session list)
      --json               Print a single structured JSON summary object
      --raw                Print raw NDJSON stream instead of formatted summary
  -h, --help               Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -a|--agent) AGENT="$2"; shift 2 ;;
    -m|--model) MODEL="$2"; shift 2 ;;
    -s|--session) SESSION="$2"; shift 2 ;;
    --fork) FORK=1; shift ;;
    --title) TITLE="$2"; shift 2 ;;
    -f|--file) ATTACH_FILES+=("$2"); shift 2 ;;
    -p|--prompt-file) PROMPT_FILE="$2"; shift 2 ;;
    --auto) AUTO=1; shift ;;
    --server) SERVER_URL="$2"; shift 2 ;;
    --standalone) STANDALONE=1; shift ;;
    --no-archive) ARCHIVE=0; shift ;;
    --json) JSON_OUT=1; shift ;;
    --raw) RAW=1; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; PROMPT_ARGS+=("$@"); break ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *) PROMPT_ARGS+=("$1"); shift ;;
  esac
done

if [[ $RAW -eq 1 && $JSON_OUT -eq 1 ]]; then
  echo "Error: --json and --raw cannot be used together." >&2
  exit 2
fi

if ! command -v opencode >/dev/null 2>&1; then
  echo "Error: opencode CLI not found on PATH." >&2
  exit 1
fi

PROMPT=""
if [[ -n "$PROMPT_FILE" ]]; then
  PROMPT="$(cat "$PROMPT_FILE")"
elif [[ ${#PROMPT_ARGS[@]} -gt 0 ]]; then
  PROMPT="${PROMPT_ARGS[*]}"
elif [[ ! -t 0 ]]; then
  PROMPT="$(cat)"
else
  echo "Error: provide a prompt via arguments, --prompt-file, or stdin." >&2
  exit 2
fi

if [[ -z "${PROMPT//[[:space:]]/}" ]]; then
  echo "Error: prompt is empty." >&2
  exit 2
fi

if [[ $STANDALONE -eq 0 && -z "$SERVER_URL" ]]; then
  SERVER_URL="http://127.0.0.1:${OPENCODE_PORT:-4096}"
fi

OC_ARGS=(run --format json)
if [[ $STANDALONE -eq 1 ]]; then
  OC_ARGS+=(--standalone)
elif [[ -n "$SERVER_URL" ]]; then
  OC_ARGS+=(--server "$SERVER_URL")
fi
if [[ $ARCHIVE -eq 1 ]]; then
  OC_ARGS+=(--archived)
fi
if [[ -n "$AGENT" ]]; then
  OC_ARGS+=(--agent "$AGENT")
fi
if [[ -n "$MODEL" ]]; then
  OC_ARGS+=(--model "$MODEL")
fi
if [[ -n "$SESSION" ]]; then
  OC_ARGS+=(--session "$SESSION")
fi
if [[ $FORK -eq 1 ]]; then
  OC_ARGS+=(--fork)
fi
if [[ -n "$TITLE" ]]; then
  OC_ARGS+=(--title "$TITLE")
fi
if [[ $AUTO -eq 1 ]]; then
  OC_ARGS+=(--auto)
fi
for af in "${ATTACH_FILES[@]}"; do
  OC_ARGS+=(--file "$af")
done

if [[ $RAW -eq 1 ]]; then
  exec opencode "${OC_ARGS[@]}" -- "$PROMPT"
fi

TMP_OUT="$(mktemp)"
trap 'rm -f "$TMP_OUT"' EXIT

set +e
opencode "${OC_ARGS[@]}" -- "$PROMPT" >"$TMP_OUT" 2>&1
RC=$?
set -e

if command -v bun >/dev/null 2>&1; then
  bun -e '
    const fs = require("fs");
    const [path, rcStr, agentArg, modelArg, jsonOutStr] = process.argv.slice(1);
    const rc = Number(rcStr);
    const jsonOut = jsonOutStr === "1";
    const content = fs.readFileSync(path, "utf8");
    let sessionId = null;
    const texts = [];
    const tools = [];
    const errors = [];
    const rawNonJson = [];
    const tokens = { input: 0, output: 0, reasoning: 0 };

    for (const rawLine of content.split(/\r?\n/)) {
      const s = rawLine.trim();
      if (!s) continue;
      let obj;
      try {
        obj = JSON.parse(s);
      } catch {
        rawNonJson.push(s);
        continue;
      }
      if (!sessionId && obj && typeof obj === "object" && obj.sessionID) {
        sessionId = obj.sessionID;
      }
      const evType = obj?.type;
      const part = obj && typeof obj.part === "object" && obj.part ? obj.part : {};
      if (evType === "text") {
        if (part.text) texts.push(String(part.text));
      } else if (evType === "tool_use" || evType === "tool_call" || evType === "tool") {
        const name = part.tool || part.name || obj.tool;
        if (name) tools.push(String(name));
      } else if (evType === "error") {
        errors.push(obj);
      } else if (evType === "step_finish") {
        const tk = part.tokens;
        if (tk && typeof tk === "object") {
          tokens.input += Number(tk.input || 0);
          tokens.output += Number(tk.output || 0);
          tokens.reasoning += Number(tk.reasoning || 0);
        }
      }
    }

    if (jsonOut) {
      const payload = {
        ok: rc === 0 && errors.length === 0,
        exit_code: rc,
        agent: agentArg || null,
        model: modelArg || null,
        session_id: sessionId,
        text: texts.join("\n"),
        tools_used: tools,
        tokens,
        errors,
        raw_output: rawNonJson,
      };
      console.log(JSON.stringify(payload, null, 2));
      process.exit(rc);
    }

    console.log(`agent: ${agentArg || "default"} | model: ${modelArg || "agent-default"}`);
    if (sessionId) console.log(`session_id: ${sessionId}`);
    if (tools.length) console.log(`tools_used: ${tools.join(", ")}`);
    if (tokens.input || tokens.output || tokens.reasoning) {
      console.log(`tokens: in=${tokens.input} out=${tokens.output} reasoning=${tokens.reasoning}`);
    }
    console.log("---");
    if (texts.length) console.log(texts.join("\n"));
    if (errors.length) {
      console.error("\n[ERRORS]");
      console.error(errors.map((e) => JSON.stringify(e)).join("\n"));
    }
    if (rawNonJson.length && (rc !== 0 || texts.length === 0)) {
      console.log("\n[RAW OUTPUT]");
      console.log(rawNonJson.join("\n"));
    }
    process.exit(rc);
  ' "$TMP_OUT" "$RC" "$AGENT" "$MODEL" "$JSON_OUT"
elif command -v python3 >/dev/null 2>&1; then
  python3 - "$TMP_OUT" "$RC" "$AGENT" "$MODEL" "$JSON_OUT" <<'PY'
import json
import sys

path, rc_str, agent_arg, model_arg, json_out_str = sys.argv[1:6]
rc = int(rc_str)
json_out = json_out_str == "1"

session_id = None
texts = []
tools = []
errors = []
tokens = {"input": 0, "output": 0, "reasoning": 0}
raw_non_json = []

with open(path, "r", encoding="utf-8", errors="replace") as f:
    for line in f:
        s = line.strip()
        if not s:
            continue
        try:
            obj = json.loads(s)
        except json.JSONDecodeError:
            raw_non_json.append(s)
            continue
        if not session_id and isinstance(obj, dict) and obj.get("sessionID"):
            session_id = obj["sessionID"]
        ev_type = obj.get("type") if isinstance(obj, dict) else None
        part = obj.get("part") if isinstance(obj, dict) and isinstance(obj.get("part"), dict) else {}
        if ev_type == "text":
            t = part.get("text")
            if t:
                texts.append(str(t))
        elif ev_type in ("tool_use", "tool_call", "tool"):
            name = part.get("tool") or part.get("name") or obj.get("tool")
            if name:
                tools.append(str(name))
        elif ev_type == "error":
            errors.append(obj)
        elif ev_type == "step_finish":
            tk = part.get("tokens")
            if isinstance(tk, dict):
                tokens["input"] += int(tk.get("input", 0) or 0)
                tokens["output"] += int(tk.get("output", 0) or 0)
                tokens["reasoning"] += int(tk.get("reasoning", 0) or 0)

if json_out:
    payload = {
        "ok": rc == 0 and len(errors) == 0,
        "exit_code": rc,
        "agent": agent_arg or None,
        "model": model_arg or None,
        "session_id": session_id,
        "text": "\n".join(texts),
        "tools_used": tools,
        "tokens": tokens,
        "errors": errors,
        "raw_output": raw_non_json,
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    sys.exit(rc)

print(f"agent: {agent_arg or 'default'} | model: {model_arg or 'agent-default'}")
if session_id:
    print(f"session_id: {session_id}")
if tools:
    print(f"tools_used: {', '.join(tools)}")
if any(tokens.values()):
    print(f"tokens: in={tokens['input']} out={tokens['output']} reasoning={tokens['reasoning']}")
print("---")
if texts:
    print("\n".join(texts))
if errors:
    print("\n[ERRORS]", file=sys.stderr)
    print("\n".join(json.dumps(e, ensure_ascii=False) for e in errors), file=sys.stderr)
if raw_non_json and (rc != 0 or not texts):
    print("\n[RAW OUTPUT]")
    print("\n".join(raw_non_json))

sys.exit(rc)
PY
else
  if [[ $JSON_OUT -eq 1 ]]; then
    echo "Error: --json requires bun or python3." >&2
    exit 1
  fi
  cat "$TMP_OUT"
  exit "$RC"
fi
