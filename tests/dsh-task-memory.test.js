import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { apply } from "../dsh-task-memory/index.js";
import { runMemoryCli } from "../dsh-task-memory/cli-process.js";

const cli = path.resolve(import.meta.dir, "../memory.sh");
const canonicalTemp = await realpath(tmpdir());
const directories = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = await mkdtemp(path.join(canonicalTemp, "dsh-task-memory-test-"));
  directories.push(directory);
  const workspace = path.join(directory, "workspace");
  const memoryRoot = path.join(directory, "memory root");
  await mkdir(workspace);
  await mkdir(memoryRoot);
  const config = { workspace, memoryRoot, memoryCli: cli,
    modeByPreset: { project: "serious", development: "build", personal: "casual", review: "plan", temp: "temp" } };
  return { directory, memoryRoot, config, ...host(config) };
}

function host(config) {
  const registrations = new Map(), sections = [], sessions = new Map();
  const ctx = {
    tools: { register(definition, { when }) { registrations.set(definition.name, { ...definition, when }); } },
    systemPrompt: { section(section) { sections.push(section); } },
    planMode: { get: (agent) => agent.plan },
    sessionQuery: {
      async readEvent({ sessionId, seq, before, after }, signal) {
        signal.throwIfAborted();
        const agent = sessions.get(sessionId);
        if (!agent || !agent.events[seq]) throw new Error("No such event");
        const startSeq = Math.max(0, seq - before);
        return { session: agent.session.header, inheritedEventCount: agent.inheritedEventCount,
          target: agent.events[seq], events: agent.events.slice(startSeq, seq + after + 1), startSeq };
      },
    },
  };
  apply(ctx, config);
  function session(id, agentPreset = "project", { cwd = config.workspace, inheritedEventCount = 0, origin } = {}) {
    const agent = { session: { id, seq: 0, header: { id, cwd, agentPreset, isSeeded: inheritedEventCount > 0, origin } },
      plan: { active: false }, events: [], inheritedEventCount };
    sessions.set(id, agent);
    return agent;
  }
  function event(agent, content, { kind = "user", type = "user/message" } = {}) {
    const seq = agent.events.length;
    agent.events.push({ seq, type, time: 1000 + seq, data: { message: { content, source: { kind } } } });
    agent.session.seq = agent.events.length;
    return seq;
  }
  let counter = 0;
  const execution = (agent, extra) => ({ agent, signal: new AbortController().signal, callId: `call-${++counter}`,
    rootCallId: "root-1", ...extra });
  const tool = (name) => registrations.get(`dsh_memory_${name}`);
  const when = (agent, name) => tool(name).when(execution(agent));
  async function call(agent, name, args = {}, extra) {
    return JSON.parse(await tool(name).execute(args, execution(agent, extra)));
  }
  return { ctx, registrations, sections, session, event, when, call };
}

const install = "install Microsoft Office";
const corrected = "remove Microsoft Office, keep WPS";
const card = { slug: "office-wps", title: "Office and WPS", aliases: ["office suite"] };
const target = { name: "topic-office-wps.md", scope: "shared" };
const handoff = { topic: "office-handoff", goal: "Track the request", conclusion: "Pending review", details: "Only record the instruction, no system action." };
const provenanceLine = (pointer) => `> DSH provenance: \`${JSON.stringify(pointer)}\``;

async function readPages(call, agent, args) {
  let result, text = "", offset = 0, revision;
  do {
    ({ results: [result] } = await call(agent, "read", { ...args, offset, limit: 71 }));
    expect(result.offset).toBe(offset);
    revision ??= result.revision;
    expect(result.revision).toBe(revision);
    text += result.text;
    offset = result.nextOffset;
  } while (offset !== null);
  expect(text.length).toBe(result.total);
  return { ...result, text };
}

test("a fresh DSH session finds the corrected task and verifies both sources using the superseded wording", async () => {
  const { config, memoryRoot, registrations, sections, session, event, call } = await fixture();
  expect(registrations.size).toBe(6);
  expect(sections[0].name).toBe("opencode-docker:task-memory");
  const original = session("office-request");
  expect(sections[0].text({ agent: original })).toContain("dsh_memory_recall");
  expect((await call(original, "recall")).spaces[0].topics).toEqual([]);
  expect((await call(original, "search", { query: install })).matches).toBe(0);
  await call(original, "read", { name: "MEMORY.md", scope: "shared" });
  expect(await readdir(memoryRoot)).toEqual([]);

  const originalSeq = event(original, install);
  const initial = await call(original, "topic_upsert", { ...card, summary: install,
    content: `# Office and WPS\n\n## Current goal\n${install}`, sourceSeqs: [originalSeq] });
  const before = await readPages(call, original, target);
  expect(initial).toMatchObject({ ...target, provenance: { sessionId: "office-request", sourceSeqs: [originalSeq] } });
  expect(before.metadata.summary).toBe(install);
  expect(before.text).toContain(`## Current goal\n${install}`);
  expect(before.text).not.toContain(corrected);

  const correction = session("office-correction");
  const correctionSeq = event(correction, [{ type: "text", text: corrected }]);
  const content = `# Office and WPS\n\n## Current goal\n${corrected}\n\n### Status\nRequested; no application changes made.\n\n## History\n- Superseded: ${install}\n\n${provenanceLine(initial.provenance)}`;
  const replacement = { ...card, summary: corrected, content, sourceSeqs: [correctionSeq] };
  await expect(call(correction, "topic_upsert", replacement)).rejects.toThrow(/revision|exist/i);
  const updated = await call(correction, "topic_upsert", { ...replacement, expectedRevision: before.revision });
  expect(updated).toMatchObject({ ...target, id: initial.id, provenance: { sessionId: "office-correction", sourceSeqs: [correctionSeq] } });
  await expect(call(correction, "topic_upsert", { ...replacement, expectedRevision: before.revision })).rejects.toThrow(/revision|changed/i);

  // A new adapter instance sees the same store and only the historical source
  // logs. The reader's own log does not contain either request.
  const freshHost = host(config);
  const freshOriginal = freshHost.session("office-request");
  freshHost.event(freshOriginal, install);
  const freshCorrection = freshHost.session("office-correction");
  freshHost.event(freshCorrection, [{ type: "text", text: corrected }]);
  const reader = freshHost.session("office-fresh-reader", "development");
  const search = await freshHost.call(reader, "search", { query: "Install Microsoft Office" });
  expect(search.matches).toBe(1);
  expect(search.results[0]).toMatchObject({ ...target, metadata: { id: initial.id, summary: corrected } });
  const state = await readPages(freshHost.call, reader, target);
  const current = await readPages(freshHost.call, reader, { ...target, section: "Current goal" });
  expect(state.revision).not.toBe(before.revision);
  expect(current.revision).toBe(state.revision);
  expect(current.text).toContain(`## Current goal\n${corrected}`);
  expect(current.text).toContain("### Status");
  expect(current.text).not.toContain(install);
  expect(state.text).toContain(`## History\n- Superseded: ${install}`);
  const savedSources = [...state.text.matchAll(/^> DSH provenance: `(.*)`$/gm)].map(match => JSON.parse(match[1]));
  expect(savedSources).toEqual([initial.provenance, updated.provenance]);
  for (const [pointer, text] of [[savedSources[0], install], [savedSources[1], corrected]]) {
    expect(await freshHost.call(reader, "evidence", { sessionId: pointer.sessionId, seq: pointer.sourceSeqs[0] }))
      .toMatchObject({ sessionId: pointer.sessionId, seq: pointer.sourceSeqs[0], text });
  }
  expect((await freshHost.call(reader, "recall")).spaces[0].topics).toHaveLength(1);
}, 20000);

test("permissions use the live session and plan state, and block evidence outside the accessible space", async () => {
  const { session, event, when, call } = await fixture();
  const project = session("shared");
  const casual = session("private", "personal");
  const casualSeq = event(casual, "Only save this in private.");
  expect((await call(casual, "recall")).spaces.map(({ scope }) => scope)).toEqual(["shared", "private"]);
  const saved = await call(casual, "record", { ...handoff, sourceSeqs: [casualSeq] }, { callId: "retry-me" });
  const retry = await call(casual, "record", { ...handoff, sourceSeqs: [casualSeq] }, { callId: "retry-me" });
  expect(retry).toEqual(saved);
  expect(saved.scope).toBe("private");
  await expect(call(casual, "record", { ...handoff, scope: "shared", sourceSeqs: [casualSeq] })).rejects.toThrow(/private memory only/);
  await expect(call(casual, "record", { ...handoff, share: true, sourceSeqs: [casualSeq] })).rejects.toThrow(/Unknown memory argument/);
  await expect(call(project, "read", { name: saved.name, scope: "private" })).rejects.toThrow(/cannot read/);
  await expect(call(project, "evidence", { sessionId: "private", seq: casualSeq })).rejects.toThrow(/accessible workspace or memory space/);
  const personalReader = session("private-reader", "personal");
  expect((await call(personalReader, "evidence", { sessionId: "private", seq: casualSeq })).text).toBe("Only save this in private.");

  const review = session("review-only", "review");
  expect(when(review, "search")).toBe(true);
  expect(when(review, "topic_upsert")).toBe(false);
  for (const plan of [{ active: true }, { active: false, pending: true }, { active: true, pending: false }]) {
    casual.plan = plan;
    expect((await call(casual, "recall")).spaces.map(({ scope }) => scope)).toEqual(["shared"]);
    expect(when(casual, "record")).toBe(false);
    await expect(call(casual, "record", { ...handoff, sourceSeqs: [casualSeq] })).rejects.toThrow(/unavailable/);
    await expect(call(casual, "evidence", { seq: casualSeq })).rejects.toThrow(/accessible workspace or memory space/);
  }
  for (const isolated of [session("temp", "temp"), session("unmapped", "unknown"),
    session("other", "project", { cwd: "/another/workspace" }), session("child", "project", { origin: "subagent" })]) {
    event(isolated, "Not visible.");
    expect(when(isolated, "recall")).toBe(false);
    await expect(call(isolated, "recall")).rejects.toThrow(/unavailable/);
    await expect(call(project, "evidence", { sessionId: isolated.session.id, seq: 0 })).rejects.toThrow(/accessible workspace or memory space/);
  }
  await expect(call(project, "evidence", { sessionId: "unknown-session", seq: 0 })).rejects.toThrow(/unavailable/);
  expect(host({}).registrations.size).toBe(0);
  expect(() => host({ workspace: "." })).toThrow(/normalized absolute path/);
  const stopped = AbortSignal.abort(new Error("already cancelled"));
  await expect(call(project, "recall", {}, { signal: stopped })).rejects.toThrow(/already cancelled/);
}, 20000);

test("evidence pages raw log windows and excludes inherited or synthetic user events", async () => {
  const { session, event, call } = await fixture();
  const fork = session("fork", "project", { inheritedEventCount: 2 });
  const inherited = event(fork, "inherited user message");
  event(fork, "inherited non-user event", { type: "turn/end" });
  const long = "a".repeat(2399) + "中🧭末";
  const owned = event(fork, long);
  const fake = event(fork, "synthetic user message", { kind: "agent" });
  for (let i = 0; i < 24; i++) event(fork, "non-user event", { type: "turn/end" });
  const first = await call(fork, "evidence");
  expect(first).toMatchObject({ events: [], nextBeforeSeq: 4 });
  const second = await call(fork, "evidence", { beforeSeq: first.nextBeforeSeq });
  expect(second.events.map(e => e.seq)).toEqual([owned]);
  expect(second.nextBeforeSeq).toBeNull();
  const page = await call(fork, "evidence", { seq: owned });
  expect(page.nextOffset).toBe(2400);
  const tail = await call(fork, "evidence", { seq: owned, offset: page.nextOffset });
  expect(page.text + tail.text).toBe(long);
  expect(tail.nextOffset).toBeNull();
  for (const seq of [inherited, fake]) {
    await expect(call(fork, "evidence", { seq })).rejects.toThrow(/original user-message/);
    await expect(call(fork, "record", { ...handoff, sourceSeqs: [seq] })).rejects.toThrow(/original text user message/);
  }
  await expect(call(fork, "record", { ...handoff, sourceSeqs: [owned, owned] })).rejects.toThrow(/distinct sourceSeqs/);
  await expect(call(fork, "evidence", { seq: owned, beforeSeq: 4 })).rejects.toThrow(/Choose seq/);
});

test("the CLI adapter cancels an in-flight process and rejects oversize output", async () => {
  const { config, directory } = await fixture();
  // These wrappers exec Bun so the tracked process is also the only worker.
  async function executable(name, script) {
    const filename = path.join(directory, name);
    await writeFile(filename, `#!/bin/sh\nexec bun -e '${script}'\n`, { mode: 0o700 });
    return { ...config, memoryCli: filename };
  }
  const noisy = await executable("oversize", 'process.stdout.write("x".repeat(600000)); process.stderr.write("y".repeat(600000));');
  await expect(runMemoryCli(noisy, "recall", "shared", { signal: new AbortController().signal })).rejects.toThrow(/exceeded 1 MiB/);
  const worker = await executable("in-flight", 'setInterval(() => {}, 1000);');
  const controller = new AbortController();
  const promise = runMemoryCli(worker, "recall", "shared", { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(new Error("cancelled mid-call")), 60);
  try { await expect(promise).rejects.toThrow(/cancelled mid-call/); } finally { clearTimeout(timer); }
});
