const state = {
  sessions: [],
  currentSessionId: null,
  snapshot: null,
  ws: null,
  wsConnected: false,
  reconnectAttempt: 0,
  reconnectTimer: null,
  pingTimer: null,
  attachments: [],
  sending: false,
  autoScroll: true,
};

const el = {
  sidebar: document.getElementById("sidebar"),
  drawerBackdrop: document.getElementById("drawer-backdrop"),
  openDrawerBtn: document.getElementById("open-drawer-btn"),
  closeDrawerBtn: document.getElementById("close-drawer-btn"),
  themeToggle: document.getElementById("theme-toggle"),
  themeColorMeta: document.getElementById("theme-color-meta"),
  wsDot: document.getElementById("ws-dot"),
  newChatBtn: document.getElementById("new-chat-btn"),
  quickNewBtn: document.getElementById("quick-new-btn"),
  forkBtn: document.getElementById("fork-btn"),
  reloadBtn: document.getElementById("reload-btn"),
  sessionList: document.getElementById("session-list"),
  workspacePath: document.getElementById("workspace-path"),
  agentVersion: document.getElementById("agent-version"),
  sessionTitle: document.getElementById("session-title"),
  configPill: document.getElementById("config-pill"),
  configPillText: document.getElementById("config-pill-text"),
  usageBadge: document.getElementById("usage-badge"),
  viewport: document.getElementById("messages-viewport"),
  messages: document.getElementById("messages"),
  scrollBottomBtn: document.getElementById("scroll-bottom-btn"),
  permissionsDock: document.getElementById("permissions-dock"),
  slashMenu: document.getElementById("slash-menu"),
  attachmentStrip: document.getElementById("attachment-strip"),
  composerForm: document.getElementById("composer-form"),
  imageInput: document.getElementById("image-input"),
  attachBtn: document.getElementById("attach-btn"),
  promptInput: document.getElementById("prompt-input"),
  sendBtn: document.getElementById("send-btn"),
  stopBtn: document.getElementById("stop-btn"),
  configSheet: document.getElementById("config-sheet"),
  configSheetBackdrop: document.getElementById("config-sheet-backdrop"),
  configSheetBody: document.getElementById("config-sheet-body"),
  closeSheetBtn: document.getElementById("close-sheet-btn"),
  toastContainer: document.getElementById("toast-container"),
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(text) {
  let out = escapeHtml(text);
  const codeSpans = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]);
  return out;
}

function renderMarkdown(raw) {
  const src = String(raw || "").replace(/\r\n/g, "\n");
  const lines = src.split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || "text";
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const rawCode = buf.join("\n");
      html.push(
        `<div class="code-block"><div class="code-header"><span>${escapeHtml(lang)}</span>` +
          `<button class="copy-code-btn" type="button" data-copy="${escapeHtml(rawCode)}">复制</button></div>` +
          `<pre><code>${escapeHtml(rawCode)}</code></pre></div>`,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const lvl = heading[1].length;
      html.push(`<h${lvl}>${renderInline(heading[2])}</h${lvl}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      html.push("<hr>");
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      html.push(`<blockquote>${renderInline(quoteLines.join("\n")).replace(/\n/g, "<br>")}</blockquote>`);
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const splitRow = (r) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const th = headers.map((h) => `<th>${renderInline(h)}</th>`).join("");
      const tb = rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("");
      html.push(`<table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      html.push(`<ul>${items.map((it) => `<li>${renderInline(it)}</li>`).join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      html.push(`<ol>${items.map((it) => `<li>${renderInline(it)}</li>`).join("")}</ol>`);
      continue;
    }

    // Paragraph
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !lines[i].startsWith(">") &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    html.push(`<p>${para.map(renderInline).join("<br>")}</p>`);
  }

  return html.join("");
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "2-digit", day: "2-digit" });
}

function formatTokens(n) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function showToast(text, duration = 2600) {
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = text;
  el.toastContainer.appendChild(node);
  setTimeout(() => node.remove(), duration);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers,
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// Theme
function initTheme() {
  const saved = localStorage.getItem("agy_web_theme");
  const prefersLight = window.matchMedia?.("(prefers-color-scheme: light)")?.matches;
  const theme = saved || (prefersLight ? "light" : "dark");
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("agy_web_theme", theme);
  el.themeColorMeta.setAttribute("content", theme === "light" ? "#ffffff" : "#101217");
}

// Drawer & Config Sheet
function openDrawer() {
  el.sidebar.classList.add("open");
  el.drawerBackdrop.hidden = false;
}

function closeDrawer() {
  el.sidebar.classList.remove("open");
  el.drawerBackdrop.hidden = true;
}

function openConfigSheet() {
  renderConfigSheet();
  el.configSheetBackdrop.hidden = false;
  el.configSheet.hidden = false;
}

function closeConfigSheet() {
  el.configSheetBackdrop.hidden = true;
  el.configSheet.hidden = true;
}

// Session list rendering
function renderSessionList() {
  el.sessionList.innerHTML = "";
  if (!state.sessions.length) {
    const empty = document.createElement("div");
    empty.className = "footer-meta";
    empty.style.padding = "12px";
    empty.textContent = "还没有会话，点上方新建一个吧";
    el.sessionList.appendChild(empty);
    return;
  }

  for (const s of state.sessions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `session-item${s.sessionId === state.currentSessionId ? " active" : ""}`;
    btn.dataset.sessionId = s.sessionId;

    const top = document.createElement("div");
    top.className = "session-item-top";
    const title = document.createElement("span");
    title.className = "session-item-title";
    title.textContent = s.title || "未命名对话";
    top.appendChild(title);

    if (s.pendingPermissionsCount > 0) {
      const badge = document.createElement("span");
      badge.className = "badge-perm";
      badge.textContent = `待审批 ${s.pendingPermissionsCount}`;
      top.appendChild(badge);
    }

    const meta = document.createElement("div");
    meta.className = "session-item-meta";
    meta.textContent = formatTime(s.updatedAt);
    if (s.running) {
      const run = document.createElement("span");
      run.className = "badge-running";
      run.textContent = "· 生成中";
      meta.appendChild(run);
    }

    btn.appendChild(top);
    btn.appendChild(meta);
    btn.addEventListener("click", () => {
      closeDrawer();
      selectSession(s.sessionId);
    });
    el.sessionList.appendChild(btn);
  }
}

function renderHeaderMeta() {
  const snap = state.snapshot;
  el.sessionTitle.textContent = snap?.title || "Agy WebUI";

  const opts = snap?.configOptions || [];
  if (!opts.length) {
    el.configPillText.textContent = "默认配置";
  } else {
    const parts = opts.map((opt) => {
      const found = opt.options?.find((o) => o.value === opt.currentValue);
      return found ? found.name : opt.currentValue;
    });
    el.configPillText.textContent = parts.filter(Boolean).join(" · ");
  }

  if (snap?.usage && snap.usage.size > 0) {
    el.usageBadge.hidden = false;
    el.usageBadge.textContent = `${formatTokens(snap.usage.used)} / ${formatTokens(snap.usage.size)}`;
  } else {
    el.usageBadge.hidden = true;
  }

  const running = Boolean(snap?.running);
  el.sendBtn.hidden = running;
  el.stopBtn.hidden = !running;
  updateComposerDisabled();
}

function updateComposerDisabled() {
  const hasPendingAtt = state.attachments.some((a) => a.pending);
  el.sendBtn.disabled = state.sending || hasPendingAtt;
}

function setLiveStatus(text) {
  let row = document.getElementById("live-status-row");
  if (!text) {
    if (row) row.remove();
    return;
  }
  if (!row) {
    row = document.createElement("div");
    row.id = "live-status-row";
    row.className = "live-status-row";
    row.innerHTML = '<span class="pulse-dot"></span><span class="live-status-text"></span>';
  }
  row.querySelector(".live-status-text").textContent = text;
  el.messages.appendChild(row);
  if (state.autoScroll) scrollToBottom(false);
}

function renderConfigSheet() {
  el.configSheetBody.innerHTML = "";
  const opts = state.snapshot?.configOptions || [];
  if (!opts.length) {
    el.configSheetBody.textContent = "当前会话暂无可切换参数。";
    return;
  }

  for (const opt of opts) {
    const group = document.createElement("div");
    group.className = "config-group";

    const label = document.createElement("label");
    label.textContent = opt.name || opt.id;
    label.htmlFor = `cfg-${opt.id}`;

    const select = document.createElement("select");
    select.id = `cfg-${opt.id}`;
    select.className = "config-select";

    for (const choice of opt.options || []) {
      const o = document.createElement("option");
      o.value = choice.value;
      o.textContent = choice.name || choice.value;
      if (choice.value === opt.currentValue) o.selected = true;
      select.appendChild(o);
    }

    const desc = document.createElement("div");
    desc.className = "config-desc";
    const updateDesc = () => {
      const found = (opt.options || []).find((c) => c.value === select.value);
      desc.textContent = found?.description || "";
    };
    updateDesc();

    select.addEventListener("change", async () => {
      updateDesc();
      if (!state.currentSessionId) return;
      try {
        const res = await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/config`, {
          method: "POST",
          body: JSON.stringify({ configId: opt.id, value: select.value }),
        });
        if (state.snapshot && Array.isArray(res.configOptions)) {
          state.snapshot.configOptions = res.configOptions;
          renderHeaderMeta();
        }
        showToast(`已切换 ${opt.name || opt.id}`);
      } catch (err) {
        showToast(`切换失败：${err.message}`);
      }
    });

    group.appendChild(label);
    group.appendChild(select);
    group.appendChild(desc);
    el.configSheetBody.appendChild(group);
  }
}

// Messages rendering (incremental updates per item ID)
function buildItemElement(item) {
  const wrap = document.createElement("div");
  wrap.className = "msg-row";
  wrap.dataset.itemId = item.id;
  updateItemElement(wrap, item);
  return wrap;
}

function updateItemElement(wrap, item) {
  if (item.type === "user") {
    let bubble = wrap.querySelector(".msg-user");
    if (bubble && bubble.dataset.rendered === "1") return;
    if (!bubble) {
      wrap.innerHTML = "";
      bubble = document.createElement("div");
      bubble.className = "msg-user";
      wrap.appendChild(bubble);
    }
    bubble.innerHTML = "";
    if (Array.isArray(item.images) && item.images.length) {
      const strip = document.createElement("div");
      strip.className = "msg-images";
      for (const img of item.images) {
        const imageEl = document.createElement("img");
        imageEl.src = img.url ? img.url : `data:${img.mimeType || "image/png"};base64,${img.data}`;
        imageEl.alt = "attachment";
        imageEl.loading = "lazy";
        strip.appendChild(imageEl);
      }
      bubble.appendChild(strip);
    }
    if (item.text) {
      const textDiv = document.createElement("div");
      textDiv.textContent = item.text;
      bubble.appendChild(textDiv);
    }
    bubble.dataset.rendered = "1";
    return;
  }

  if (item.type === "assistant") {
    let body = wrap.querySelector(".msg-assistant");
    if (!body) {
      wrap.innerHTML = "";
      body = document.createElement("div");
      body.className = "msg-assistant md";
      wrap.appendChild(body);
    }
    body.classList.toggle("streaming", Boolean(item.streaming));
    body.innerHTML = renderMarkdown(item.text || "");
    return;
  }

  if (item.type === "thought") {
    let details = wrap.querySelector("details.thought-card");
    if (!details) {
      wrap.innerHTML = "";
      details = document.createElement("details");
      details.className = "thought-card";
      const summary = document.createElement("summary");
      const body = document.createElement("div");
      body.className = "thought-body";
      details.appendChild(summary);
      details.appendChild(body);
      wrap.appendChild(details);
    }
    const summary = details.querySelector("summary");
    summary.innerHTML = item.streaming
      ? '<span class="pulse-dot"></span><span>思考中…</span>'
      : "<span>💭 思考过程</span>";
    details.querySelector(".thought-body").textContent = item.text || "";
    return;
  }

  if (item.type === "tool") {
    let details = wrap.querySelector("details.tool-card");
    if (!details) {
      wrap.innerHTML = "";
      details = document.createElement("details");
      details.className = "tool-card";
      const summary = document.createElement("summary");
      const body = document.createElement("div");
      body.className = "tool-body";
      details.appendChild(summary);
      details.appendChild(body);
      wrap.appendChild(details);
    }
    const status = item.status || "in_progress";
    const summary = details.querySelector("summary");
    summary.innerHTML =
      `<span class="tool-status ${escapeHtml(status)}">${escapeHtml(status)}</span>` +
      `<span class="tool-title">${escapeHtml(item.title || item.name || "工具调用")}</span>`;

    const body = details.querySelector(".tool-body");
    body.innerHTML = "";
    if (item.args !== null && item.args !== undefined) {
      const label = document.createElement("div");
      label.className = "tool-section-label";
      label.textContent = "参数";
      const pre = document.createElement("pre");
      pre.className = "tool-pre";
      pre.textContent = typeof item.args === "string" ? item.args : JSON.stringify(item.args, null, 2);
      body.appendChild(label);
      body.appendChild(pre);
    }
    if (item.output) {
      const label = document.createElement("div");
      label.className = "tool-section-label";
      label.textContent = "输出";
      const pre = document.createElement("pre");
      pre.className = "tool-pre";
      pre.textContent = item.output.length > 6000 ? `${item.output.slice(0, 6000)}\n…(已截断)` : item.output;
      body.appendChild(label);
      body.appendChild(pre);
    }
    return;
  }

  if (item.type === "error") {
    wrap.innerHTML = `<div class="msg-error">${escapeHtml(item.text || "发生错误")}</div>`;
  }
}

function renderAllMessages() {
  const msgs = state.snapshot?.messages || [];
  el.messages.innerHTML = "";
  if (!msgs.length) {
    el.messages.innerHTML =
      '<div class="empty-state"><h2>局域网直连已就绪</h2>' +
      "<p>发条消息开始聊，或者点左上角切回你电脑终端里聊一半的会话。</p></div>";
    return;
  }
  for (const item of msgs) {
    el.messages.appendChild(buildItemElement(item));
  }
  if (state.snapshot?.running) {
    setLiveStatus("正在生成回复…");
  }
  scrollToBottom(true);
}

function upsertMessageItem(item) {
  if (!item || !item.id || !state.snapshot) return;
  const empty = el.messages.querySelector(".empty-state");
  if (empty) empty.remove();

  const list = state.snapshot.messages;
  const idx = list.findIndex((m) => m.id === item.id);
  if (idx >= 0) {
    list[idx] = item;
  } else {
    list.push(item);
  }

  let node = el.messages.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`);
  if (node) {
    updateItemElement(node, item);
  } else {
    node = buildItemElement(item);
    const liveRow = document.getElementById("live-status-row");
    if (liveRow) el.messages.insertBefore(node, liveRow);
    else el.messages.appendChild(node);
  }
  if (state.autoScroll) scrollToBottom(false);
}

function renderPermissions() {
  const perms = state.snapshot?.pendingPermissions || [];
  el.permissionsDock.innerHTML = "";
  if (!perms.length) {
    el.permissionsDock.hidden = true;
    return;
  }
  el.permissionsDock.hidden = false;

  for (const perm of perms) {
    const card = document.createElement("div");
    card.className = "perm-card";

    const title = document.createElement("div");
    title.className = "perm-title";
    title.textContent = `需要确认：${perm.toolCall?.title || perm.toolCall?.name || "工具权限"}`;
    card.appendChild(title);

    const rawDetail = perm.toolCall?.rawInput ?? perm.toolCall?.args ?? perm.toolCall;
    if (rawDetail) {
      const detail = document.createElement("pre");
      detail.className = "perm-detail";
      detail.textContent = typeof rawDetail === "string" ? rawDetail : JSON.stringify(rawDetail, null, 2);
      card.appendChild(detail);
    }

    const actions = document.createElement("div");
    actions.className = "perm-actions";
    const options = Array.isArray(perm.options) && perm.options.length
      ? perm.options
      : [{ optionId: "allow_once", name: "允许", kind: "allow_once" }];

    for (const opt of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isReject = String(opt.kind || "").startsWith("reject");
      btn.className = `perm-btn ${isReject ? "reject" : "allow"}`;
      btn.textContent = opt.name || opt.optionId;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await api(`/api/permissions/${encodeURIComponent(perm.requestId)}`, {
            method: "POST",
            body: JSON.stringify({ optionId: opt.optionId }),
          });
        } catch (err) {
          showToast(`审批失败：${err.message}`);
          btn.disabled = false;
        }
      });
      actions.appendChild(btn);
    }
    card.appendChild(actions);
    el.permissionsDock.appendChild(card);
  }
}

// Scroll tracking
function isNearBottom() {
  const { scrollTop, scrollHeight, clientHeight } = el.viewport;
  return scrollHeight - scrollTop - clientHeight < 90;
}

function scrollToBottom(force = false) {
  if (!force && !state.autoScroll) return;
  requestAnimationFrame(() => {
    el.viewport.scrollTop = el.viewport.scrollHeight;
    el.scrollBottomBtn.hidden = true;
  });
}

// Sessions actions
async function refreshSessions() {
  const data = await api("/api/sessions");
  state.sessions = data.sessions || [];
  if (data.cwd) el.workspacePath.textContent = data.cwd;
  if (data.agentInfo) {
    el.agentVersion.textContent = `${data.agentInfo.name || "ACP"} v${data.agentInfo.version || ""}`;
  }
  renderSessionList();
}

async function selectSession(sessionId, { reload = false } = {}) {
  state.currentSessionId = sessionId;
  localStorage.setItem("agy_web_last_session", sessionId);
  history.replaceState(null, "", `#session=${encodeURIComponent(sessionId)}`);
  renderSessionList();
  subscribeWs(sessionId, { silent: true });

  try {
    const query = reload ? "?reload=1" : "";
    const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}${query}`);
    state.snapshot = data.snapshot;
    renderHeaderMeta();
    renderAllMessages();
    renderPermissions();
  } catch (err) {
    showToast(`加载会话失败：${err.message}`);
  }
}

async function createNewSession() {
  try {
    const data = await api("/api/sessions", { method: "POST", body: JSON.stringify({}) });
    state.snapshot = data.snapshot;
    state.currentSessionId = data.snapshot.sessionId;
    localStorage.setItem("agy_web_last_session", state.currentSessionId);
    history.replaceState(null, "", `#session=${encodeURIComponent(state.currentSessionId)}`);
    subscribeWs(state.currentSessionId);
    renderHeaderMeta();
    renderAllMessages();
    renderPermissions();
    closeDrawer();
    await refreshSessions();
    el.promptInput.focus();
  } catch (err) {
    showToast(`新建会话失败：${err.message}`);
  }
}

async function forkCurrentSession() {
  if (!state.currentSessionId) return;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/fork`, {
      method: "POST",
    });
    state.snapshot = data.snapshot;
    state.currentSessionId = data.snapshot.sessionId;
    localStorage.setItem("agy_web_last_session", state.currentSessionId);
    history.replaceState(null, "", `#session=${encodeURIComponent(state.currentSessionId)}`);
    subscribeWs(state.currentSessionId);
    renderHeaderMeta();
    renderAllMessages();
    renderPermissions();
    await refreshSessions();
    showToast("已分叉出新会话");
  } catch (err) {
    showToast(`分叉失败：${err.message}`);
  }
}

// Composer & attachments
function autoResizeInput() {
  el.promptInput.style.height = "auto";
  el.promptInput.style.height = `${Math.min(el.promptInput.scrollHeight, 150)}px`;
}

function formatBytesKb(base64Len) {
  const bytes = Math.round((base64Len * 3) / 4);
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function renderAttachments() {
  el.attachmentStrip.innerHTML = "";
  if (!state.attachments.length) {
    el.attachmentStrip.hidden = true;
    updateComposerDisabled();
    return;
  }
  el.attachmentStrip.hidden = false;
  state.attachments.forEach((att, index) => {
    const box = document.createElement("div");
    box.className = "attachment-thumb";
    if (att.pending) {
      box.innerHTML = '<div class="attachment-pending"><span class="spinner"></span><span>处理中</span></div>';
    } else {
      const img = document.createElement("img");
      img.src = `data:${att.mimeType};base64,${att.data}`;
      img.alt = att.name || "image";
      box.appendChild(img);
      const size = document.createElement("span");
      size.className = "attachment-size";
      size.textContent = formatBytesKb(att.data.length);
      box.appendChild(size);
    }
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "attachment-remove";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      state.attachments.splice(index, 1);
      renderAttachments();
    });
    box.appendChild(rm);
    el.attachmentStrip.appendChild(box);
  });
  updateComposerDisabled();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

async function prepareImageFile(file) {
  const MAX_EDGE = 1600;
  const COMPRESS_THRESHOLD = 450 * 1024;
  const rawDataUrl = await readFileAsDataUrl(file);
  const rawBase64 = rawDataUrl.split(",")[1] || "";

  if (file.size <= COMPRESS_THRESHOLD || file.type === "image/gif") {
    return { name: file.name, mimeType: file.type || "image/png", data: rawBase64 };
  }

  try {
    const img = await new Promise((resolve, reject) => {
      const elImg = new Image();
      elImg.onload = () => resolve(elImg);
      elImg.onerror = () => reject(new Error("decode failed"));
      elImg.src = rawDataUrl;
    });
    const maxDim = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const scale = maxDim > MAX_EDGE ? MAX_EDGE / maxDim : 1;
    const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, w, h);

    const compressedUrl = canvas.toDataURL("image/jpeg", 0.86);
    const compressedBase64 = compressedUrl.split(",")[1] || "";
    if (compressedBase64 && compressedBase64.length < rawBase64.length) {
      return { name: file.name, mimeType: "image/jpeg", data: compressedBase64 };
    }
  } catch {
    // Fallback to original bytes if canvas compression is unavailable.
  }

  return { name: file.name, mimeType: file.type || "image/png", data: rawBase64 };
}

async function addImageFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;

  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) {
      showToast(`图片 ${file.name} 超过 20MB，已跳过`);
      continue;
    }
    const placeholder = { pending: true, name: file.name };
    state.attachments.push(placeholder);
    renderAttachments();

    try {
      const prepared = await prepareImageFile(file);
      const idx = state.attachments.indexOf(placeholder);
      if (idx >= 0) {
        if (prepared.data) state.attachments[idx] = prepared;
        else state.attachments.splice(idx, 1);
      }
    } catch {
      const idx = state.attachments.indexOf(placeholder);
      if (idx >= 0) state.attachments.splice(idx, 1);
      showToast(`读取图片 ${file.name} 失败`);
    }
    renderAttachments();
  }
}

function updateSlashMenu() {
  const val = el.promptInput.value;
  if (!val.startsWith("/") || /\s/.test(val)) {
    el.slashMenu.hidden = true;
    return;
  }
  const cmds = state.snapshot?.availableCommands || [];
  const q = val.slice(1).toLowerCase();
  const matched = cmds.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 10);
  if (!matched.length) {
    el.slashMenu.hidden = true;
    return;
  }
  el.slashMenu.innerHTML = "";
  for (const cmd of matched) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "slash-item";
    btn.innerHTML =
      `<span class="slash-name">/${escapeHtml(cmd.name)}</span>` +
      `<span class="slash-desc">${escapeHtml(cmd.description || "")}</span>`;
    btn.addEventListener("click", () => {
      el.promptInput.value = `/${cmd.name} `;
      el.slashMenu.hidden = true;
      autoResizeInput();
      el.promptInput.focus();
    });
    el.slashMenu.appendChild(btn);
  }
  el.slashMenu.hidden = false;
}

function postJsonWithProgress(url, payload, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.upload.addEventListener("progress", (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    });
    xhr.addEventListener("load", () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        reject(new Error(data.error || `HTTP ${xhr.status}`));
      }
    });
    xhr.addEventListener("error", () => reject(new Error("网络错误，上传中断")));
    xhr.addEventListener("abort", () => reject(new Error("上传已取消")));
    xhr.send(JSON.stringify(payload));
  });
}

function removeOptimisticBubble() {
  const opt = el.messages.querySelector('[data-optimistic="1"]');
  if (opt) opt.remove();
}

async function sendCurrentPrompt() {
  if (state.sending || state.attachments.some((a) => a.pending)) return;
  const text = el.promptInput.value;
  const images = state.attachments.map(({ data, mimeType }) => ({ data, mimeType }));
  if (!text.trim() && !images.length) return;
  if (!state.currentSessionId) {
    await createNewSession();
  }
  if (!state.currentSessionId) return;

  const savedAttachments = [...state.attachments];
  state.sending = true;
  el.promptInput.value = "";
  autoResizeInput();
  el.slashMenu.hidden = true;
  state.attachments = [];
  renderAttachments();
  state.autoScroll = true;

  // Show optimistic bubble immediately so mobile taps feel instant.
  const empty = el.messages.querySelector(".empty-state");
  if (empty) empty.remove();
  removeOptimisticBubble();
  const optNode = buildItemElement({ id: "__optimistic__", type: "user", text, images });
  optNode.dataset.optimistic = "1";
  const bubble = optNode.querySelector(".msg-user");
  if (bubble) {
    bubble.classList.add("optimistic");
    const statusLine = document.createElement("div");
    statusLine.className = "msg-upload-status";
    statusLine.innerHTML = `<span class="spinner"></span><span class="upload-label">${images.length ? "正在上传图片 0%…" : "正在发送…"}</span>`;
    bubble.appendChild(statusLine);
  }
  el.messages.appendChild(optNode);
  setLiveStatus("");
  scrollToBottom(true);

  try {
    const endpoint = `/api/sessions/${encodeURIComponent(state.currentSessionId)}/prompt`;
    await postJsonWithProgress(endpoint, { text, images }, (pct) => {
      if (!images.length) return;
      const label = pct < 100 ? `正在上传图片 ${pct}%…` : "上传完成，等待响应…";
      const labelEl = optNode.querySelector(".upload-label");
      if (labelEl) labelEl.textContent = label;
    });
  } catch (err) {
    removeOptimisticBubble();
    setLiveStatus("");
    showToast(`发送失败：${err.message}`);
    el.promptInput.value = text;
    state.attachments = savedAttachments;
    renderAttachments();
    autoResizeInput();
  } finally {
    state.sending = false;
    updateComposerDisabled();
  }
}

async function cancelCurrentPrompt() {
  if (!state.currentSessionId) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(state.currentSessionId)}/cancel`, { method: "POST" });
  } catch (err) {
    showToast(`停止失败：${err.message}`);
  }
}

// WebSocket with auto-reconnect & mobile sleep recovery
function setWsStatus(status) {
  el.wsDot.className = `status-dot ${status}`;
  el.wsDot.title = status === "connected" ? "已连接" : status === "error" ? "已断开" : "连接中";
}

function subscribeWs(sessionId, { silent = false } = {}) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN && sessionId) {
    state.ws.send(JSON.stringify({ type: "subscribe", sessionId, silent }));
  }
}

function connectWs() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const query = state.currentSessionId ? `?sessionId=${encodeURIComponent(state.currentSessionId)}` : "";
  const ws = new WebSocket(`${proto}//${location.host}/ws${query}`);
  state.ws = ws;
  setWsStatus("");

  ws.addEventListener("open", () => {
    const wasReconnect = state.reconnectAttempt > 0;
    state.wsConnected = true;
    state.reconnectAttempt = 0;
    setWsStatus("connected");
    if (state.currentSessionId) subscribeWs(state.currentSessionId);
    if (wasReconnect) {
      refreshSessions().catch(() => {});
      if (state.currentSessionId) selectSession(state.currentSessionId).catch(() => {});
    }
    if (state.pingTimer) clearInterval(state.pingTimer);
    state.pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    }, 20_000);
  });

  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleWsMessage(msg);
  });

  ws.addEventListener("close", () => {
    state.wsConnected = false;
    setWsStatus("error");
    if (state.pingTimer) {
      clearInterval(state.pingTimer);
      state.pingTimer = null;
    }
    const delay = Math.min(5000, 800 * Math.pow(1.6, state.reconnectAttempt++));
    state.reconnectTimer = setTimeout(connectWs, delay);
  });
}

function handleWsMessage(msg) {
  if (msg.type === "pong") return;

  if (msg.type === "bridge_status") {
    if (msg.agentInfo) {
      el.agentVersion.textContent = `${msg.agentInfo.name || "ACP"} v${msg.agentInfo.version || ""}`;
    }
    if (!msg.connected && msg.error) {
      showToast(`ACP 后端断开，正在等待重连…`);
    }
    return;
  }

  if (msg.type === "sessions_changed") {
    refreshSessions().catch(() => {});
    return;
  }

  if (msg.type === "session_snapshot" && msg.snapshot?.sessionId === state.currentSessionId) {
    state.snapshot = msg.snapshot;
    renderHeaderMeta();
    renderAllMessages();
    renderPermissions();
    return;
  }

  if (msg.type === "permission_request") {
    if (msg.sessionId === state.currentSessionId && state.snapshot) {
      state.snapshot.pendingPermissions = state.snapshot.pendingPermissions || [];
      if (!state.snapshot.pendingPermissions.some((p) => p.requestId === msg.permission.requestId)) {
        state.snapshot.pendingPermissions.push(msg.permission);
      }
      renderPermissions();
    } else {
      showToast("另一会话有待审批权限请求");
    }
    return;
  }

  if (msg.type === "permission_resolved") {
    if (msg.sessionId === state.currentSessionId && state.snapshot) {
      state.snapshot.pendingPermissions = (state.snapshot.pendingPermissions || []).filter(
        (p) => p.requestId !== msg.requestId,
      );
      renderPermissions();
    }
    return;
  }

  if (msg.sessionId !== state.currentSessionId || !state.snapshot) return;

  if (msg.type === "turn_start") {
    state.snapshot.running = true;
    const optNode = el.messages.querySelector('[data-optimistic="1"]');
    if (optNode && msg.userItem?.id) {
      // Promote optimistic bubble in-place so already-decoded <img> elements never flash.
      delete optNode.dataset.optimistic;
      optNode.dataset.itemId = msg.userItem.id;
      const bubble = optNode.querySelector(".msg-user");
      if (bubble) {
        bubble.classList.remove("optimistic");
        bubble.querySelector(".msg-upload-status")?.remove();
      }
      const list = state.snapshot.messages;
      if (!list.some((m) => m.id === msg.userItem.id)) list.push(msg.userItem);
    } else {
      removeOptimisticBubble();
      if (msg.userItem) upsertMessageItem(msg.userItem);
    }
    const hasImgs = Array.isArray(msg.userItem?.images) && msg.userItem.images.length > 0;
    setLiveStatus(hasImgs ? "图片已送达，等待模型读取并思考…" : "等待模型响应…");
    renderHeaderMeta();
    return;
  }

  if (msg.type === "turn_error" && msg.error) {
    removeOptimisticBubble();
    setLiveStatus("");
    upsertMessageItem(msg.error);
    return;
  }

  if (msg.type === "turn_end") {
    removeOptimisticBubble();
    setLiveStatus("");
    state.snapshot.running = false;
    for (const item of state.snapshot.messages) {
      if (item.streaming) {
        item.streaming = false;
        const node = el.messages.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`);
        if (node) updateItemElement(node, item);
      }
    }
    renderHeaderMeta();
    return;
  }

  if (msg.type === "session_update") {
    const delta = msg.snapshotDelta || {};
    const kind = msg.update?.sessionUpdate;
    if (delta.item) upsertMessageItem(delta.item);
    if (
      kind === "agent_thought_chunk" ||
      kind === "tool_call" ||
      kind === "tool_call_update" ||
      kind === "agent_message_chunk"
    ) {
      // The thought card, tool card, or streaming message already displays live progress.
      setLiveStatus("");
    }
    if (delta.configOptions) {
      state.snapshot.configOptions = delta.configOptions;
      renderHeaderMeta();
    }
    if (delta.usage) {
      state.snapshot.usage = delta.usage;
      renderHeaderMeta();
    }
    if (typeof delta.title === "string") {
      state.snapshot.title = delta.title;
      renderHeaderMeta();
    }
    if (Array.isArray(delta.availableCommands)) {
      state.snapshot.availableCommands = delta.availableCommands;
    }
  }
}

// Event wiring
el.openDrawerBtn.addEventListener("click", openDrawer);
el.closeDrawerBtn.addEventListener("click", closeDrawer);
el.drawerBackdrop.addEventListener("click", closeDrawer);
el.themeToggle.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  applyTheme(next);
});
el.newChatBtn.addEventListener("click", createNewSession);
el.quickNewBtn.addEventListener("click", createNewSession);
el.forkBtn.addEventListener("click", forkCurrentSession);
el.reloadBtn.addEventListener("click", () => {
  if (state.currentSessionId) {
    selectSession(state.currentSessionId, { reload: true });
    showToast("已重新同步会话");
  }
});
el.configPill.addEventListener("click", openConfigSheet);
el.closeSheetBtn.addEventListener("click", closeConfigSheet);
el.configSheetBackdrop.addEventListener("click", closeConfigSheet);

el.viewport.addEventListener("scroll", () => {
  state.autoScroll = isNearBottom();
  el.scrollBottomBtn.hidden = state.autoScroll;
});
el.scrollBottomBtn.addEventListener("click", () => {
  state.autoScroll = true;
  scrollToBottom(true);
});

el.messages.addEventListener("click", async (ev) => {
  const btn = ev.target.closest(".copy-code-btn");
  if (!btn) return;
  try {
    await navigator.clipboard.writeText(btn.dataset.copy || "");
    btn.textContent = "已复制";
    setTimeout(() => (btn.textContent = "复制"), 1400);
  } catch {
    showToast("复制失败，请手动选中");
  }
});

el.attachBtn.addEventListener("click", () => el.imageInput.click());
el.imageInput.addEventListener("change", () => {
  addImageFiles(el.imageInput.files);
  el.imageInput.value = "";
});

el.promptInput.addEventListener("paste", (ev) => {
  const files = ev.clipboardData?.files;
  if (files && files.length) addImageFiles(files);
});

el.promptInput.addEventListener("input", () => {
  autoResizeInput();
  updateSlashMenu();
});

const isTouchDevice = () => window.matchMedia?.("(pointer: coarse)")?.matches;
el.promptInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !isTouchDevice()) {
    ev.preventDefault();
    sendCurrentPrompt();
  }
});

el.composerForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  sendCurrentPrompt();
});
el.stopBtn.addEventListener("click", cancelCurrentPrompt);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    // Only reconnect when the socket actually dropped (e.g. phone screen sleep);
    // avoid re-fetching and wiping DOM when returning from the photo picker.
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      connectWs();
    }
  }
});

// Boot
async function boot() {
  initTheme();
  connectWs();
  try {
    await refreshSessions();
    const hashMatch = location.hash.match(/^#session=(.+)$/);
    const hashId = hashMatch ? decodeURIComponent(hashMatch[1]) : null;
    const savedId = localStorage.getItem("agy_web_last_session");
    const ids = new Set(state.sessions.map((s) => s.sessionId));
    const target = (hashId && ids.has(hashId) && hashId) ||
      (savedId && ids.has(savedId) && savedId) ||
      state.sessions[0]?.sessionId;
    if (target) {
      await selectSession(target);
    } else {
      await createNewSession();
    }
  } catch (err) {
    showToast(`初始化失败：${err.message}`);
  }
}

boot();
