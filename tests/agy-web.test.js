import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hydrateMessagesWithTranscriptImages } from "../agy-web/acp-bridge.js";
import { startAgyWeb } from "../agy-web/server.js";

const MOCK_ACP_SCRIPT = `
const dec = new TextDecoder();
let buf = "";
const send = (obj) => {
  process.stdout.write(JSON.stringify(obj) + "\\n");
};

let pendingPermResolve = null;
let sessionSeq = 1;
const sessions = new Map([
  ["ses_existing", { title: "Existing Chat", updatedAt: "2026-12-04T07:00:00Z", history: [
    { role: "user", text: "Hello history" },
    { role: "assistant", text: "Welcome back!" },
  ]}],
]);

let configOptions = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "auto", name: "Auto" },
    ],
  },
];

async function handle(msg) {
  if (msg.id !== undefined && !msg.method) {
    if (pendingPermResolve) {
      const fn = pendingPermResolve;
      pendingPermResolve = null;
      fn(msg.result);
    }
    return;
  }

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Mock ACP", version: "0.0.1" },
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
      },
    });
    return;
  }

  if (msg.method === "session/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessions: [...sessions.entries()].map(([sessionId, s]) => ({
          sessionId,
          cwd: "/tmp/ws",
          title: s.title,
          updatedAt: s.updatedAt,
        })),
      },
    });
    return;
  }

  if (msg.method === "session/new") {
    const sid = "ses_new_" + (sessionSeq++);
    sessions.set(sid, { title: "New Chat", updatedAt: new Date().toISOString(), history: [] });
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: sid, configOptions } });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "plan", description: "Plan carefully" }],
        },
      },
    });
    return;
  }

  if (msg.method === "session/load") {
    const sid = msg.params.sessionId;
    const s = sessions.get(sid);
    if (!s) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "not found" } });
      return;
    }
    for (const h of s.history) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: h.role === "user" ? "user_message_chunk" : "agent_message_chunk",
            content: { type: "text", text: h.text },
          },
        },
      });
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
    return;
  }

  if (msg.method === "session/close") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }

  if (msg.method === "session/set_config_option") {
    const { configId, value } = msg.params;
    configOptions = configOptions.map((c) => (c.id === configId ? { ...c, currentValue: value } : c));
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
    return;
  }

  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const textBlock = (msg.params.prompt || []).find((b) => b.type === "text")?.text || "";

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking..." } },
      },
    });

    if (textBlock.includes("NEED_PERM")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_1",
            name: "run_command",
            title: "Run echo hi",
            status: "in_progress",
            args: { cmd: "echo hi" },
          },
        },
      });

      const permOutcome = await new Promise((resolve) => {
        pendingPermResolve = resolve;
        send({
          jsonrpc: "2.0",
          id: 9001,
          method: "session/request_permission",
          params: {
            sessionId: sid,
            toolCall: { toolCallId: "tc_1", title: "Run echo hi", rawInput: { cmd: "echo hi" } },
            options: [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject_once", name: "Reject", kind: "reject_once" },
            ],
          },
        });
      });

      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_1",
            status: "completed",
            rawOutput: "perm=" + permOutcome?.outcome?.optionId,
          },
        },
      });
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Echo: " + textBlock } },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 1234, size: 1000000 } },
    });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn", usage: { totalTokens: 1234 } },
    });
    return;
  }
}

for await (const chunk of Bun.stdin.stream()) {
  buf += dec.decode(chunk, { stream: true });
  const lines = buf.split("\\n");
  buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    handle(JSON.parse(line));
  }
}
`;

test("agy-web serves UI with Basic Auth + cookie WS auth and streams ACP turns + permissions", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agy-web-test-"));
  const mockPath = path.join(dir, "mock-acp.js");
  await writeFile(mockPath, MOCK_ACP_SCRIPT);

  const instance = startAgyWeb({
    host: "127.0.0.1",
    port: 0,
    cwd: dir,
    password: "secret-pass",
    acpCommand: ["bun", mockPath],
  });

  const basicHeader = "Basic " + Buffer.from("opencode:secret-pass").toString("base64");
  const url = (p) => new URL(p, instance.url);

  try {
    // Unauthenticated request rejected
    expect((await fetch(url("/"))).status).toBe(401);
    expect((await fetch(url("/api/health"))).status).toBe(401);

    // Authenticated static + cookie issuance
    const homeRes = await fetch(url("/"), { headers: { Authorization: basicHeader } });
    expect(homeRes.status).toBe(200);
    expect(await homeRes.text()).toContain("Agy WebUI");
    const setCookie = homeRes.headers.get("set-cookie");
    expect(setCookie).toContain("agy_web_auth=");
    const cookieHeader = setCookie.split(";")[0];

    // Static allowlist and method guard
    expect((await fetch(url("/server.js"), { headers: { Cookie: cookieHeader } })).status).toBe(404);
    expect((await fetch(url("/"), { method: "POST", headers: { Cookie: cookieHeader } })).status).toBe(405);

    // List and load existing session via cookie auth
    const listData = await (await fetch(url("/api/sessions"), { headers: { Cookie: cookieHeader } })).json();
    expect(listData.sessions.map((s) => s.sessionId)).toContain("ses_existing");

    const loaded = await (await fetch(url("/api/sessions/ses_existing"), { headers: { Cookie: cookieHeader } })).json();
    expect(loaded.snapshot.messages.map((m) => [m.type, m.text])).toEqual([
      ["user", "Hello history"],
      ["assistant", "Welcome back!"],
    ]);

    // Create new session & switch model
    const created = await (
      await fetch(url("/api/sessions"), {
        method: "POST",
        headers: { Cookie: cookieHeader, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json();
    const sid = created.snapshot.sessionId;
    expect(sid).toBe("ses_new_1");

    const cfg = await (
      await fetch(url(`/api/sessions/${sid}/config`), {
        method: "POST",
        headers: { Cookie: cookieHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ configId: "model", value: "gemini-4-hydrogen" }),
      })
    ).json();
    expect(cfg.configOptions.find((o) => o.id === "model").currentValue).toBe("gemini-4-hydrogen");

    // Connect WebSocket using only the issued session cookie (mobile Safari pattern)
    const wsUrl = url(`/ws?sessionId=${sid}`).toString().replace(/^http/, "ws");
    const wsEvents = [];
    let turnEndResolve;
    const turnEndPromise = new Promise((r) => (turnEndResolve = r));

    const ws = new WebSocket(wsUrl, { headers: { Cookie: cookieHeader } });
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });

    ws.addEventListener("message", async (ev) => {
      const msg = JSON.parse(String(ev.data));
      wsEvents.push(msg);
      if (msg.type === "permission_request") {
        await fetch(url(`/api/permissions/${msg.permission.requestId}`), {
          method: "POST",
          headers: { Cookie: cookieHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ optionId: "allow_once" }),
        });
      }
      if (msg.type === "turn_end") {
        turnEndResolve(msg);
      }
    });

    // Trigger prompt that requests permission, runs tool, streams thought + answer
    const promptRes = await fetch(url(`/api/sessions/${sid}/prompt`), {
      method: "POST",
      headers: { Cookie: cookieHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Please run NEED_PERM" }),
    });
    expect(promptRes.status).toBe(202);

    const endMsg = await turnEndPromise;
    expect(endMsg.stopReason).toBe("end_turn");
    ws.close();

    // Verify reconnect snapshot holds complete timeline with resolved tool output
    const snapRes = await (await fetch(url(`/api/sessions/${sid}`), { headers: { Cookie: cookieHeader } })).json();
    const types = snapRes.snapshot.messages.map((m) => m.type);
    expect(types).toEqual(["user", "thought", "tool", "assistant"]);
    expect(snapRes.snapshot.messages[2].output).toBe("perm=allow_once");
    expect(snapRes.snapshot.messages[3].text).toBe("Echo: Please run NEED_PERM");
    expect(snapRes.snapshot.pendingPermissions).toEqual([]);
    expect(snapRes.snapshot.usage).toEqual({ used: 1234, size: 1000000 });
  } finally {
    await instance.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});

test("agy-web hydrates historical uploaded images from transcript and serves media safely", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agy-web-media-"));
  const mockPath = path.join(dir, "mock-acp.js");
  await writeFile(mockPath, MOCK_ACP_SCRIPT);

  const brainRoot = path.join(dir, "brain");
  const sid = "ses_existing";
  const logsDir = path.join(brainRoot, sid, ".system_generated", "logs");
  const mediaDir = path.join(brainRoot, sid, ".user_uploaded");
  await mkdir(logsDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  await writeFile(path.join(mediaDir, "uploaded_media_1.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  await writeFile(path.join(mediaDir, "uploaded_media_2.gif"), Buffer.from("GIF89a"));
  await writeFile(
    path.join(logsDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 1,
        type: "USER_INPUT",
        created_at: "2026-12-04T08:00:00Z",
        content: `<USER_REQUEST>\nHello history\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n- ${mediaDir}/uploaded_media_1.jpg\n</ADDITIONAL_METADATA>`,
      }),
      JSON.stringify({
        step_index: 2,
        type: "USER_INPUT",
        created_at: "2026-12-04T08:01:00Z",
        content: `<USER_REQUEST>\n\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n- ${mediaDir}/uploaded_media_2.gif\n</ADDITIONAL_METADATA>`,
      }),
    ].join("\n") + "\n",
  );

  // Direct unit check on hydration helper
  const hydrated = hydrateMessagesWithTranscriptImages(
    [
      { id: "u1", type: "user", text: "Hello history", images: [] },
      { id: "a1", type: "assistant", text: "Welcome back!" },
      { id: "a2", type: "assistant", text: "Nice GIF!" },
    ],
    brainRoot,
    sid,
  );
  expect(hydrated.map((m) => [m.type, m.text, m.images?.map((i) => i.filename) || []])).toEqual([
    ["user", "Hello history", ["uploaded_media_1.jpg"]],
    ["assistant", "Welcome back!", []],
    ["user", "", ["uploaded_media_2.gif"]],
    ["assistant", "Nice GIF!", []],
  ]);

  const instance = startAgyWeb({
    host: "127.0.0.1",
    port: 0,
    cwd: dir,
    brainRoot,
    password: "pw",
    acpCommand: ["bun", mockPath],
  });
  const auth = { Authorization: "Basic " + Buffer.from("u:pw").toString("base64") };
  const url = (p) => new URL(p, instance.url);

  try {
    const loaded = await (await fetch(url(`/api/sessions/${sid}`), { headers: auth })).json();
    const userImgs = loaded.snapshot.messages.filter((m) => m.type === "user").map((m) => m.images?.[0]?.url);
    expect(userImgs).toEqual([
      "/api/sessions/ses_existing/media/uploaded_media_1.jpg",
      "/api/sessions/ses_existing/media/uploaded_media_2.gif",
    ]);

    const imgRes = await fetch(url("/api/sessions/ses_existing/media/uploaded_media_2.gif"), { headers: auth });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/gif");
    expect(imgRes.headers.get("cache-control")).toContain("max-age=86400");
    expect(await imgRes.text()).toBe("GIF89a");

    // Reject traversal & unauthenticated access
    expect((await fetch(url("/api/sessions/ses_existing/media/uploaded_media_2.gif"))).status).toBe(401);
    expect((await fetch(url("/api/sessions/ses_existing/media/..%2Fsecret.txt"), { headers: auth })).status).toBe(404);
  } finally {
    await instance.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});
