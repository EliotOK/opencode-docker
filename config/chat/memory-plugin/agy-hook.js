export const DEFAULT_AGY_BOOT_LIMIT = 8000;
const MAX_RECENT_LINE = 260;

function clipLine(line, max = MAX_RECENT_LINE) {
  const clean = String(line ?? "").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function formatSpace({ scope, memory, recent, topics = [] }) {
  const body = memory?.text?.trim() ?? "";
  const recentLines = (recent ?? []).map((line) => clipLine(line)).filter(Boolean);
  const sectionTitles = (memory?.sections ?? []).map(({ title }) => title).filter(Boolean);
  if (!body && !recentLines.length && !sectionTitles.length && !topics.length) return "";
  const parts = [`## Space: ${scope} (mode: ${memory?.mode ?? "overview"})`];
  if (body) {
    parts.push(body);
  } else if (sectionTitles.length) {
    parts.push(`No summary section found. Available MEMORY.md sections: ${sectionTitles.join(", ")}`);
  }
  if (recentLines.length) {
    parts.push(`### Recent records (${scope})\n${recentLines.map((line) => `- ${line}`).join("\n")}`);
  }
  if (topics.length) parts.push(`### Topic cards (${scope})\n${topics.map(t => clipLine(`- ${t.name}: ${t.title} — ${t.summary}`)).join("\n")}`);
  return parts.join("\n\n");
}

export function formatBootMessage(recalled, { limit = DEFAULT_AGY_BOOT_LIMIT } = {}) {
  const blocks = (recalled?.spaces ?? []).map(formatSpace).filter(Boolean);
  if (!blocks.length) return "";
  const activeSpaces = (recalled?.spaces ?? [])
    .filter((entry) => formatSpace(entry))
    .map(({ scope }) => scope)
    .join(",");
  const openTag = `<workspace_memory_boot spaces="${activeSpaces}">`;
  const closeTag = "</workspace_memory_boot>";
  const header = [
    openTag,
    "Automatic read-only startup recall from workspace-memory. Integrate relevant context naturally; use memory_read (with exact section title) or memory_search for further details without repeating memory_recall unless needed.",
  ].join("\n");
  const full = `${header}\n\n${blocks.join("\n\n---\n\n")}\n${closeTag}`;
  let message = full;
  if (full.length > limit) {
    const suffix = `\n\n[truncated at ${limit} chars; call memory_read with section for full details]\n${closeTag}`;
    message = limit < suffix.length
      ? full.slice(0, limit)
      : `${full.slice(0, limit - suffix.length).trimEnd()}${suffix}`;
  }
  return message;
}

export function formatAgySessionStart(recalled, options) {
  const message = formatBootMessage(recalled, options);
  if (!message) return { injectSteps: [] };
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: message,
        },
      },
    ],
  };
}
