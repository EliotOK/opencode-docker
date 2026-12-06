import fs from "node:fs";
import path from "node:path";

const SAFE_ID_RE = /^[\w-]+$/;
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
const DEFAULT_LOG_TAIL_BYTES = 64 * 1024;
const PREVIEW_TAIL_BYTES = 4096;

function isSafeId(value) {
  return typeof value === "string" && SAFE_ID_RE.test(value);
}

function unwrapTranscriptArg(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    trimmed === "true" ||
    trimmed === "false" ||
    /^-?\d+(?:\.\d+)?$/.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through for truncated JSON strings in compact transcript.jsonl.
    }
  }
  if (trimmed.startsWith('"')) {
    return trimmed.slice(1).replace(/\\n/g, "\n").replace(/\\"/g, '"');
  }
  return value;
}

function parseIsoMs(iso) {
  if (typeof iso !== "string" || !iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function maxIso(...values) {
  let best = "";
  let bestMs = 0;
  for (const v of values) {
    const ms = parseIsoMs(v);
    if (ms > bestMs) {
      bestMs = ms;
      best = v;
    }
  }
  return best;
}

export function cleanTerminalLog(raw) {
  if (typeof raw !== "string" || !raw) return "";
  const noAnsi = raw.replace(ANSI_ESCAPE_RE, "");
  const lines = noAnsi.split("\n");
  const cleaned = [];
  for (const line of lines) {
    if (!line.includes("\r")) {
      cleaned.push(line);
      continue;
    }
    // Keep the final non-empty carriage-return overwrite segment (e.g. progress bars).
    const parts = line.split("\r");
    let chosen = "";
    for (let i = parts.length - 1; i >= 0; i--) {
      if (parts[i].trim()) {
        chosen = parts[i];
        break;
      }
    }
    cleaned.push(chosen);
  }
  return cleaned.join("\n");
}

function readTailSync(filePath, maxBytes) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const size = stat.size;
  const readSize = Math.min(size, maxBytes);
  const offset = Math.max(0, size - readSize);
  let text = "";
  if (readSize > 0) {
    let fd = null;
    try {
      fd = fs.openSync(filePath, "r");
      const buf = Buffer.allocUnsafe(readSize);
      const bytesRead = fs.readSync(fd, buf, 0, readSize, offset);
      text = buf.subarray(0, bytesRead).toString("utf8");
      if (offset > 0) {
        const nl = text.indexOf("\n");
        if (nl >= 0 && nl < 512) text = text.slice(nl + 1);
      }
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close errors.
        }
      }
    }
  }
  return {
    text,
    size,
    truncated: offset > 0,
    mtimeIso: stat.mtime.toISOString(),
  };
}

function lastNonEmptyLine(text, maxLen = 160) {
  const cleaned = cleanTerminalLog(text);
  const lines = cleaned.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed) {
      return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
    }
  }
  return "";
}

function readTranscriptEntries(brainRoot, sessionId) {
  if (!brainRoot || !isSafeId(sessionId)) return [];
  const filePath = path.join(brainRoot, sessionId, ".system_generated", "logs", "transcript.jsonl");
  if (!fs.existsSync(filePath)) return [];
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const entries = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {
      // Ignore partial line while writer is flushing.
    }
  }
  return entries;
}

function readSessionMessages(brainRoot, sessionId) {
  if (!brainRoot || !isSafeId(sessionId)) return [];
  const dir = path.join(brainRoot, sessionId, ".system_generated", "messages");
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const messages = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name === "read.json") continue;
    try {
      const raw = fs.readFileSync(path.join(dir, name), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") messages.push(parsed);
    } catch {
      // Ignore partially written message files.
    }
  }
  messages.sort((a, b) => parseIsoMs(a.timestamp) - parseIsoMs(b.timestamp));
  return messages;
}

function parseSubagentCreatedContent(content) {
  if (typeof content !== "string" || !content.includes("Created the following subagent:")) return null;
  const idx = content.indexOf("{");
  if (idx < 0) return null;
  // Find balanced JSON object starting at first '{'
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = idx; i < content.length; i++) {
    const ch = content[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(content.slice(idx, end + 1));
    if (typeof parsed?.conversationId === "string" && isSafeId(parsed.conversationId)) {
      return parsed;
    }
  } catch {
    // Fallback regex below.
  }
  const match = content.match(/"conversationId"\s*:\s*"([\w-]+)"/);
  return match ? { conversationId: match[1] } : null;
}

function parseBackgroundTaskContent(content, sessionId) {
  if (typeof content !== "string") return null;
  const idMatch = content.match(/running as a background task with task id:\s*([^\s\n]+)/i);
  if (!idMatch) return null;
  const fullId = idMatch[1].trim();
  const shortId = fullId.includes("/") ? fullId.split("/").pop() : fullId;
  if (!shortId || !isSafeId(shortId)) return null;
  const descMatch = content.match(/Task Description:\s*([^\n]+)/);
  const logUriMatch = content.match(/Task logs are available at:\s*file:\/\/([^\s\n]+)/);
  return {
    fullId: fullId.includes("/") ? fullId : `${sessionId}/${shortId}`,
    shortId,
    description: descMatch ? descMatch[1].trim() : "",
    logPath: logUriMatch ? logUriMatch[1].trim() : "",
  };
}

function parseTaskMessageOutcome(msg) {
  const content = typeof msg?.content === "string" ? msg.content : "";
  const title = typeof msg?.renderDetails?.messageTitle === "string" ? msg.renderDetails.messageTitle : "";
  const isStillRunning =
    /still running/i.test(content) ||
    /still running/i.test(title) ||
    /notification timeout/i.test(content);
  const isFinished =
    !isStillRunning &&
    (/finished with result:/i.test(content) ||
      /finished\b/i.test(title) ||
      /Command exited with code\s+-?\d+/i.test(content) ||
      /Command failed/i.test(content) ||
      /killed/i.test(content));

  const codeMatch = content.match(/Command exited with code\s+(-?\d+)/i);
  const exitCode = codeMatch ? Number(codeMatch[1]) : null;
  const durMatch = content.match(/Duration:\s*([^\n]+)/i);
  const durationText = durMatch ? durMatch[1].trim() : "";

  let status = "running";
  if (isFinished) {
    if (exitCode !== null) {
      status = exitCode === 0 ? "completed" : "failed";
    } else if (/failed|error/i.test(content) || /failed/i.test(title)) {
      status = "failed";
    } else if (/killed|stopped|cancelled/i.test(content)) {
      status = "stopped";
    } else {
      status = "completed";
    }
  }

  let outputSnippet = "";
  const outIdx = content.indexOf("Command output:");
  if (outIdx >= 0) {
    outputSnippet = content.slice(outIdx + "Command output:".length).trim();
  } else {
    outputSnippet = content.trim();
  }
  outputSnippet = outputSnippet.replace(/^\s*Log:\s*file:\/\/\S+\s*$/gm, "").trim();

  return {
    isFinished,
    isStillRunning,
    status,
    exitCode,
    durationText,
    title: title.replace(/\s+finished$/i, "").trim(),
    timestamp: msg?.timestamp || "",
    preview: lastNonEmptyLine(outputSnippet) || (exitCode !== null ? `exit ${exitCode}` : ""),
    content,
  };
}

function summarizeToolCallName(tc) {
  const name = String(tc?.name || "").trim();
  if (!name) return "工具调用";
  const args = tc?.args && typeof tc.args === "object" ? tc.args : {};
  if (name === "read_file" || name === "edit_file" || name === "write_file") {
    const p = unwrapTranscriptArg(args.Path ?? args.path ?? "");
    const base = typeof p === "string" && p ? path.basename(p) : "";
    const verb = name === "read_file" ? "读取" : name === "edit_file" ? "编辑" : "写入";
    return base ? `${verb} ${base}` : verb;
  }
  if (name === "run_command") {
    const summary = unwrapTranscriptArg(args.toolSummary ?? "");
    if (typeof summary === "string" && summary.trim()) return `执行：${summary.trim()}`;
    const cmd = unwrapTranscriptArg(args.CommandLine ?? args.command ?? "");
    const first = typeof cmd === "string" ? cmd.trim().split("\n")[0].slice(0, 48) : "";
    return first ? `执行 ${first}` : "执行命令";
  }
  if (name === "send_message") return "汇报结果";
  if (name === "invoke_subagent") {
    const role = unwrapTranscriptArg(args.Role ?? args.TypeName ?? "");
    return role ? `启动子代理 ${role}` : "启动子代理";
  }
  if (name === "grep_search" || name === "find_by_name" || name === "search_web") {
    const q = unwrapTranscriptArg(args.Query ?? args.query ?? args.Pattern ?? "");
    return typeof q === "string" && q.trim() ? `搜索 ${q.trim().slice(0, 40)}` : "搜索";
  }
  return `调用 ${name}`;
}

function inspectSubagentTranscript(brainRoot, subagentId) {
  const entries = readTranscriptEntries(brainRoot, subagentId);
  if (!entries.length) {
    return {
      exists: false,
      stepCount: 0,
      model: "",
      updatedAt: "",
      currentActivity: "启动中…",
      lastAssistantText: "",
      hasPendingTool: false,
      hasFinishedTurn: false,
      hasError: false,
      sentReplyAt: "",
      lastTurnFinishedAt: "",
    };
  }

  let stepCount = 0;
  let model = "";
  let updatedAt = "";
  let currentActivity = "准备中…";
  let lastAssistantText = "";
  let hasPendingTool = false;
  let hasFinishedTurn = false;
  let hasError = false;
  let sentReplyAt = "";
  let lastTurnFinishedAt = "";
  let pendingToolNames = [];

  for (const entry of entries) {
    const ts = typeof entry?.created_at === "string" ? entry.created_at : "";
    if (ts) updatedAt = maxIso(updatedAt, ts);
    const type = entry?.type;
    const status = String(entry?.status || "").toUpperCase();

    if (type === "PLANNER_RESPONSE") {
      stepCount++;
      if (typeof entry.model === "string" && entry.model) model = entry.model;
      const tcs = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      if (tcs.length > 0) {
        hasError = false;
        pendingToolNames = tcs.map((tc) => summarizeToolCallName(tc));
        hasPendingTool = true;
        hasFinishedTurn = false;
        currentActivity = pendingToolNames[pendingToolNames.length - 1] || "执行工具中…";
        if (tcs.some((tc) => tc?.name === "send_message")) {
          sentReplyAt = maxIso(sentReplyAt, ts);
        }
      } else {
        pendingToolNames = [];
        hasPendingTool = false;
        const text = typeof entry.content === "string" ? entry.content.trim() : "";
        if (text) {
          lastAssistantText = text;
          currentActivity = lastNonEmptyLine(text, 90) || "已回复";
        } else if (typeof entry.thinking === "string" && entry.thinking.trim()) {
          currentActivity = `思考：${lastNonEmptyLine(entry.thinking, 80)}`;
        }
        if (status === "DONE" || status === "COMPLETED") {
          hasError = false;
          hasFinishedTurn = true;
          lastTurnFinishedAt = maxIso(lastTurnFinishedAt, ts);
        } else if (status === "ERROR" || status === "FAILED") {
          hasError = true;
        }
      }
    } else if (type === "GENERIC") {
      if (pendingToolNames.length > 0) {
        const doneLabel = pendingToolNames.shift();
        if (status === "RUNNING") {
          hasPendingTool = true;
          currentActivity = doneLabel ? `后台执行：${doneLabel}` : "后台执行中…";
        } else {
          hasPendingTool = pendingToolNames.length > 0;
          if (typeof entry.content === "string" && entry.content.includes("Message sent to")) {
            sentReplyAt = maxIso(sentReplyAt, ts);
          }
        }
      } else if (status === "RUNNING") {
        hasPendingTool = true;
      }
    } else if (type === "SYSTEM_MESSAGE") {
      // Incoming message from parent revives the subagent.
      if (typeof entry.content === "string" && entry.content.includes("[Message]")) {
        hasError = false;
        hasFinishedTurn = false;
        currentActivity = "收到新消息，继续处理…";
      }
    }
  }

  return {
    exists: true,
    stepCount,
    model,
    updatedAt,
    currentActivity,
    lastAssistantText,
    hasPendingTool,
    hasFinishedTurn,
    hasError,
    sentReplyAt,
    lastTurnFinishedAt,
  };
}

function parseRoleFromMessageTitle(title) {
  if (typeof title !== "string") return { role: "", typeName: "" };
  const m = title.match(/^Message from\s+(.+?)\s*\(([^)]+)\)\s*$/i);
  if (m) return { role: m[1].trim(), typeName: m[2].trim() };
  const m2 = title.match(/^Message from\s+(.+)$/i);
  if (m2) return { role: m2[1].trim(), typeName: "" };
  return { role: "", typeName: "" };
}

export function readSessionActivity(brainRoot, sessionId) {
  const empty = {
    sessionId,
    updatedAt: "",
    activeCount: 0,
    tasks: [],
    subagents: [],
  };
  if (!brainRoot || !isSafeId(sessionId)) return empty;

  const entries = readTranscriptEntries(brainRoot, sessionId);
  const messages = readSessionMessages(brainRoot, sessionId);
  if (!entries.length && !messages.length) return empty;

  const tasksById = new Map();
  const subagentsById = new Map();
  const killedTasks = new Map(); // shortId -> iso
  const killedSubagents = new Map(); // subId -> iso
  let killAllSubagentsAt = "";
  let lastRestartNoticeAt = "";
  const parentSentToSub = new Map(); // subId -> iso

  let pendingCalls = [];
  let pendingCallCursor = 0;

  for (const entry of entries) {
    const ts = typeof entry?.created_at === "string" ? entry.created_at : "";
    const type = entry?.type;

    if (type === "PLANNER_RESPONSE") {
      pendingCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      pendingCallCursor = 0;

      for (const tc of pendingCalls) {
        const name = String(tc?.name || "");
        const args = tc?.args && typeof tc.args === "object" ? tc.args : {};
        if (name === "send_message") {
          const recipient = unwrapTranscriptArg(args.Recipient ?? args.recipient ?? "");
          if (typeof recipient === "string" && isSafeId(recipient)) {
            parentSentToSub.set(recipient, maxIso(parentSentToSub.get(recipient), ts));
          }
        } else if (name === "manage_task") {
          const action = String(unwrapTranscriptArg(args.Action ?? args.action ?? "") || "").toLowerCase();
          const tid = String(unwrapTranscriptArg(args.TaskId ?? args.taskId ?? "") || "").trim();
          if (action === "kill" && tid) {
            const shortId = tid.includes("/") ? tid.split("/").pop() : tid;
            if (shortId) killedTasks.set(shortId, maxIso(killedTasks.get(shortId), ts));
          }
        } else if (name === "manage_subagents") {
          const action = String(unwrapTranscriptArg(args.Action ?? args.action ?? "") || "").toLowerCase();
          if (action === "kill_all") {
            killAllSubagentsAt = maxIso(killAllSubagentsAt, ts);
          } else if (action === "kill") {
            const ids = unwrapTranscriptArg(args.ConversationIds ?? args.conversationIds ?? []);
            if (Array.isArray(ids)) {
              for (const id of ids) {
                if (typeof id === "string" && isSafeId(id)) {
                  killedSubagents.set(id, maxIso(killedSubagents.get(id), ts));
                }
              }
            }
          }
        }
      }
      continue;
    }

    if (type === "GENERIC") {
      const matchedCall = pendingCallCursor < pendingCalls.length ? pendingCalls[pendingCallCursor++] : null;
      const callName = String(matchedCall?.name || "");
      const callArgs = matchedCall?.args && typeof matchedCall.args === "object" ? matchedCall.args : {};
      const content = typeof entry?.content === "string" ? entry.content : "";

      const bgTask = parseBackgroundTaskContent(content, sessionId);
      if (bgTask) {
        const toolSummary = String(unwrapTranscriptArg(callArgs.toolSummary ?? "") || "").trim();
        const cmdLine = String(unwrapTranscriptArg(callArgs.CommandLine ?? callArgs.command ?? "") || bgTask.description || "").trim();
        const isDaemon = Boolean(unwrapTranscriptArg(callArgs.IsDaemon ?? false));
        const firstCmdLine = cmdLine.split("\n")[0].trim();
        const logPath = path.join(brainRoot, sessionId, ".system_generated", "tasks", `${bgTask.shortId}.log`);
        tasksById.set(bgTask.shortId, {
          id: bgTask.shortId,
          fullId: bgTask.fullId,
          stepIndex: Number.isInteger(entry.step_index) ? entry.step_index : null,
          title: toolSummary || firstCmdLine || bgTask.shortId,
          command: cmdLine,
          isDaemon,
          status: "running",
          exitCode: null,
          durationText: "",
          startedAt: ts,
          completedAt: null,
          updatedAt: ts,
          logPath,
          logBytes: 0,
          preview: "",
        });
        continue;
      }

      const createdSub = parseSubagentCreatedContent(content);
      if (createdSub) {
        const role = String(unwrapTranscriptArg(callArgs.Role ?? callArgs.role ?? "") || "").trim();
        const typeName = String(unwrapTranscriptArg(callArgs.TypeName ?? callArgs.typeName ?? "") || "").trim();
        const model = String(unwrapTranscriptArg(callArgs.Model ?? callArgs.model ?? "") || "").trim();
        const prompt = String(unwrapTranscriptArg(callArgs.Prompt ?? callArgs.prompt ?? "") || "").trim();
        subagentsById.set(createdSub.conversationId, {
          conversationId: createdSub.conversationId,
          role: role || typeName || "子代理",
          typeName: typeName || "subagent",
          model: model === "inherit" ? "" : model,
          promptPreview: prompt.length > 180 ? `${prompt.slice(0, 179)}…` : prompt,
          status: "running",
          startedAt: ts,
          completedAt: null,
          updatedAt: ts,
          stepCount: 0,
          currentActivity: "启动中…",
          lastReply: "",
          lastReplyAt: "",
          messageCount: 0,
          toolCallName: callName || "invoke_subagent",
        });
      }
      continue;
    }

    if (type === "SYSTEM_MESSAGE" && typeof entry?.content === "string") {
      if (entry.content.includes("All your subagents and background tasks have been stopped")) {
        lastRestartNoticeAt = maxIso(lastRestartNoticeAt, ts);
      }
    }
  }

  // Merge message files (completions, subagent replies, server restart notices).
  for (const msg of messages) {
    const sender = typeof msg?.sender === "string" ? msg.sender : "";
    const msgTs = typeof msg?.timestamp === "string" ? msg.timestamp : "";
    const content = typeof msg?.content === "string" ? msg.content : "";

    if (sender === "system" && content.includes("All your subagents and background tasks have been stopped")) {
      lastRestartNoticeAt = maxIso(lastRestartNoticeAt, msgTs);
      continue;
    }

    if (sender.startsWith(`${sessionId}/`)) {
      const shortId = sender.slice(sessionId.length + 1);
      if (isSafeId(shortId)) {
        const outcome = parseTaskMessageOutcome(msg);
        let task = tasksById.get(shortId);
        if (!task) {
          task = {
            id: shortId,
            fullId: sender,
            stepIndex: null,
            title: outcome.title || shortId,
            command: "",
            status: "running",
            exitCode: null,
            durationText: "",
            startedAt: msgTs,
            completedAt: null,
            updatedAt: msgTs,
            logPath: path.join(brainRoot, sessionId, ".system_generated", "tasks", `${shortId}.log`),
            logBytes: 0,
            preview: "",
          };
          tasksById.set(shortId, task);
        }
        if (outcome.title && (!task.title || task.title === task.id)) {
          task.title = outcome.title;
        }
        task.updatedAt = maxIso(task.updatedAt, msgTs);
        if (outcome.isFinished) {
          task.status = outcome.status;
          if (outcome.exitCode !== null) task.exitCode = outcome.exitCode;
          if (outcome.durationText) task.durationText = outcome.durationText;
          task.completedAt = msgTs || task.updatedAt;
          if (outcome.preview) task.preview = outcome.preview;
        } else if (outcome.preview) {
          task.preview = outcome.preview;
        }
      }
      continue;
    }

    if (isSafeId(sender) && subagentsById.has(sender)) {
      const sub = subagentsById.get(sender);
      sub.messageCount += 1;
      sub.lastReply = content.trim();
      sub.lastReplyAt = maxIso(sub.lastReplyAt, msgTs);
      sub.updatedAt = maxIso(sub.updatedAt, msgTs);
      const parsedMeta = parseRoleFromMessageTitle(msg?.renderDetails?.messageTitle);
      if (parsedMeta.role && (!sub.role || sub.role === "子代理")) sub.role = parsedMeta.role;
      if (parsedMeta.typeName && (!sub.typeName || sub.typeName === "subagent")) sub.typeName = parsedMeta.typeName;
    }
  }

  // Enrich tasks with live log tail and stop/kill reconciliation.
  const tasks = [];
  for (const task of tasksById.values()) {
    const tail = readTailSync(task.logPath, PREVIEW_TAIL_BYTES);
    if (tail) {
      task.logBytes = tail.size;
      task.updatedAt = maxIso(task.updatedAt, tail.mtimeIso);
      const line = lastNonEmptyLine(tail.text, 150);
      if (line && (task.status === "running" || !task.preview)) {
        task.preview = line;
      }
    }
    if (task.status === "running") {
      const killedAt = killedTasks.get(task.id);
      if (killedAt && parseIsoMs(killedAt) >= parseIsoMs(task.startedAt)) {
        task.status = "stopped";
        task.completedAt = killedAt;
      } else if (lastRestartNoticeAt && parseIsoMs(lastRestartNoticeAt) > parseIsoMs(task.startedAt)) {
        task.status = "stopped";
        task.completedAt = lastRestartNoticeAt;
      }
    }
    tasks.push({
      id: task.id,
      fullId: task.fullId,
      stepIndex: task.stepIndex,
      title: task.title,
      command: task.command,
      isDaemon: Boolean(task.isDaemon),
      status: task.status,
      exitCode: task.exitCode,
      durationText: task.durationText,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      updatedAt: task.updatedAt,
      hasLog: Boolean(tail),
      logBytes: task.logBytes,
      preview: task.preview,
    });
  }

  // Enrich subagents with their live child transcripts.
  const subagents = [];
  for (const sub of subagentsById.values()) {
    const child = inspectSubagentTranscript(brainRoot, sub.conversationId);
    if (child.model) sub.model = child.model;
    sub.stepCount = child.stepCount;
    sub.updatedAt = maxIso(sub.updatedAt, child.updatedAt);

    const revivedAt = parentSentToSub.get(sub.conversationId) || "";
    const latestActivityStartMs = Math.max(parseIsoMs(sub.startedAt), parseIsoMs(revivedAt));
    const killedAt = maxIso(killedSubagents.get(sub.conversationId), killAllSubagentsAt);

    const killedAfterStart = killedAt && parseIsoMs(killedAt) >= latestActivityStartMs;
    const restartedAfterStart = lastRestartNoticeAt && parseIsoMs(lastRestartNoticeAt) > latestActivityStartMs;

    const repliedAfterStart = sub.lastReplyAt && parseIsoMs(sub.lastReplyAt) >= latestActivityStartMs;
    const childFinishedAfterStart =
      child.hasFinishedTurn && parseIsoMs(child.lastTurnFinishedAt) >= latestActivityStartMs;

    if (killedAfterStart) {
      sub.status = "stopped";
      sub.completedAt = killedAt;
      sub.currentActivity = "已停止";
    } else if (restartedAfterStart && !repliedAfterStart && !childFinishedAfterStart) {
      sub.status = "stopped";
      sub.completedAt = lastRestartNoticeAt;
      sub.currentActivity = "服务重启已中止";
    } else if (child.hasError && !repliedAfterStart) {
      sub.status = "failed";
      sub.completedAt = child.updatedAt || sub.updatedAt;
      sub.currentActivity = child.currentActivity || "执行出错";
    } else if (
      (repliedAfterStart && !child.hasPendingTool && parseIsoMs(child.updatedAt) <= parseIsoMs(sub.lastReplyAt) + 10_000) ||
      (childFinishedAfterStart && !child.hasPendingTool && (repliedAfterStart || Boolean(child.lastAssistantText)))
    ) {
      sub.status = "completed";
      sub.completedAt = maxIso(sub.lastReplyAt, child.lastTurnFinishedAt) || sub.updatedAt;
      sub.currentActivity = sub.lastReply
        ? lastNonEmptyLine(sub.lastReply, 90)
        : child.currentActivity || "已完成";
    } else {
      sub.status = "running";
      sub.currentActivity = child.exists ? child.currentActivity : "启动中…";
    }

    subagents.push({
      conversationId: sub.conversationId,
      role: sub.role,
      typeName: sub.typeName,
      model: sub.model,
      promptPreview: sub.promptPreview,
      status: sub.status,
      startedAt: sub.startedAt,
      completedAt: sub.completedAt,
      updatedAt: sub.updatedAt,
      stepCount: sub.stepCount,
      currentActivity: sub.currentActivity,
      lastReplyPreview: sub.lastReply ? lastNonEmptyLine(sub.lastReply, 140) : "",
      messageCount: sub.messageCount,
    });
  }

  // Sort: running first, then most recently updated.
  const sortItems = (a, b) => {
    const aRun = a.status === "running" ? 1 : 0;
    const bRun = b.status === "running" ? 1 : 0;
    if (aRun !== bRun) return bRun - aRun;
    return parseIsoMs(b.updatedAt || b.startedAt) - parseIsoMs(a.updatedAt || a.startedAt);
  };
  tasks.sort(sortItems);
  subagents.sort(sortItems);

  const activeCount =
    tasks.filter((t) => t.status === "running").length +
    subagents.filter((s) => s.status === "running").length;

  const updatedAt = maxIso(
    ...tasks.map((t) => t.updatedAt),
    ...subagents.map((s) => s.updatedAt),
  );

  return {
    sessionId,
    updatedAt,
    activeCount,
    tasks,
    subagents,
  };
}

export function readTaskDetail(brainRoot, sessionId, taskId, { maxBytes = DEFAULT_LOG_TAIL_BYTES } = {}) {
  if (!brainRoot || !isSafeId(sessionId) || !isSafeId(taskId)) {
    const err = new Error("非法的任务标识。");
    err.status = 400;
    throw err;
  }
  const activity = readSessionActivity(brainRoot, sessionId);
  const task = activity.tasks.find((t) => t.id === taskId);
  const logPath = path.join(brainRoot, sessionId, ".system_generated", "tasks", `${taskId}.log`);
  const tail = readTailSync(logPath, maxBytes);

  if (!task && !tail) {
    const err = new Error("未找到对应的后台任务或日志文件。");
    err.status = 404;
    throw err;
  }

  const messages = readSessionMessages(brainRoot, sessionId).filter(
    (m) => m?.sender === `${sessionId}/${taskId}`,
  );
  const lastMsg = messages.length ? messages[messages.length - 1] : null;
  const finalResult = lastMsg && typeof lastMsg.content === "string" ? cleanTerminalLog(lastMsg.content) : "";

  return {
    sessionId,
    task: task || {
      id: taskId,
      fullId: `${sessionId}/${taskId}`,
      title: taskId,
      command: "",
      status: "completed",
      exitCode: null,
      durationText: "",
      startedAt: tail?.mtimeIso || "",
      completedAt: null,
      updatedAt: tail?.mtimeIso || "",
      hasLog: Boolean(tail),
      logBytes: tail?.size || 0,
      preview: tail ? lastNonEmptyLine(tail.text, 150) : "",
    },
    log: tail ? cleanTerminalLog(tail.text) : "",
    logBytes: tail?.size || 0,
    truncated: Boolean(tail?.truncated),
    finalResult,
  };
}

export function readSubagentDetail(brainRoot, sessionId, subagentId, { maxEvents = 120 } = {}) {
  if (!brainRoot || !isSafeId(sessionId) || !isSafeId(subagentId)) {
    const err = new Error("非法的子代理标识。");
    err.status = 400;
    throw err;
  }
  const activity = readSessionActivity(brainRoot, sessionId);
  const sub = activity.subagents.find((s) => s.conversationId === subagentId);
  if (!sub) {
    const err = new Error("当前会话下未找到该子代理。");
    err.status = 404;
    throw err;
  }

  const entries = readTranscriptEntries(brainRoot, subagentId);
  const events = [];
  const pendingToolEvents = [];

  for (const entry of entries) {
    const ts = typeof entry?.created_at === "string" ? entry.created_at : "";
    const type = entry?.type;

    if (type === "PLANNER_RESPONSE") {
      const thinking = typeof entry.thinking === "string" ? entry.thinking.trim() : "";
      if (thinking) {
        events.push({
          kind: "thought",
          timestamp: ts,
          text: thinking.length > 1000 ? `${thinking.slice(0, 999)}…` : thinking,
        });
      }
      const tcs = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      pendingToolEvents.length = 0;
      for (const tc of tcs) {
        const label = summarizeToolCallName(tc);
        const name = String(tc?.name || "");
        const ev = {
          kind: "tool",
          timestamp: ts,
          toolName: name,
          title: label,
          status: "running",
        };
        pendingToolEvents.push(ev);
        events.push(ev);
      }
      const text = typeof entry.content === "string" ? entry.content.trim() : "";
      if (text) {
        events.push({
          kind: "assistant",
          timestamp: ts,
          text: text.length > 2500 ? `${text.slice(0, 2499)}…` : text,
        });
      }
    } else if (type === "GENERIC") {
      const status = String(entry?.status || "").toUpperCase();
      const content = typeof entry?.content === "string" ? entry.content.trim() : "";
      const prevTool = pendingToolEvents.shift();
      if (prevTool) {
        const body = content
          .replace(/^Created At:[^\n]*\n?/gm, "")
          .replace(/^Completed At:[^\n]*\n?/gm, "")
          .trim();
        const exitMatch = body.match(/Command exited with code\s+(-?\d+)/i);
        const nonZeroExit = exitMatch ? Number(exitMatch[1]) !== 0 : false;
        const cmdFailed = /^Command failed to run:/i.test(body) || nonZeroExit;
        if (status === "RUNNING") prevTool.status = "running";
        else if (status === "ERROR" || status === "FAILED" || cmdFailed) prevTool.status = "failed";
        else prevTool.status = "completed";
        prevTool.output = body.length > 800 ? `${body.slice(0, 799)}…` : body;
      }
    }
  }

  // If the subagent is no longer running, avoid leaving stale "running" spinners on tools.
  if (sub.status !== "running") {
    for (const ev of pendingToolEvents) {
      ev.status = sub.status === "failed" ? "failed" : "completed";
    }
  }

  const replies = readSessionMessages(brainRoot, sessionId)
    .filter((m) => m?.sender === subagentId)
    .map((m) => ({
      id: m.id || "",
      timestamp: m.timestamp || "",
      title: m?.renderDetails?.messageTitle || "",
      content: typeof m.content === "string" ? m.content : "",
    }));

  const sliced = events.length > maxEvents ? events.slice(-maxEvents) : events;

  return {
    sessionId,
    subagent: sub,
    events: sliced,
    totalEvents: events.length,
    replies,
  };
}

export function activitySignature(activity) {
  if (!activity) return "";
  return JSON.stringify({
    activeCount: activity.activeCount,
    tasks: activity.tasks.map((t) => [
      t.id,
      t.status,
      t.exitCode,
      t.logBytes,
      t.preview,
      t.durationText,
      t.title,
    ]),
    subagents: activity.subagents.map((s) => [
      s.conversationId,
      s.status,
      s.stepCount,
      s.currentActivity,
      s.lastReplyPreview,
      s.messageCount,
      s.model,
      s.role,
    ]),
  });
}
