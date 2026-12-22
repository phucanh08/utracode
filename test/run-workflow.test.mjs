import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setImmediate as nextImmediate, setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

import contribute from '../index.server.ts';
import { defaultDataDir } from '../server/library/files.ts';
import { agentLaunchConfig } from '../server/agent-launch.ts';
import { createLibrary } from '../server/library/index.ts';
import { isModelLimitError } from '../server/worker-model.ts';
import { workflowMetadataKey } from '../server/workflow/agents.ts';
import { createRun, readResult, readRun, readSteps, runsRoot, updateRun } from '../server/workflow/run-store.ts';
import { runWorkflow, sandboxFlags } from '../server/workflow/runner.ts';
import { loadWorkflow, prepareWorkflow } from '../server/workflow/source.ts';
import { agentProfiles, maxWorkerDepth, modeIds, roleOptions, withReferenceList, withToolRestrictions, noSubWorkersKey, worker, workerDepthKey, workerHandoff, workerSelection, workerSystemPrompt, workflowMaker } from '../shared/profiles.ts';
import { agentReferences } from '../server/agent-references.generated.ts';

const callerId = 'caller';
const workspaceId = 'workspace';
const runId = randomUUID();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// Snapshot thật của Paseo: agent cha nằm ở labels, không có trường parentAgentId.
const parentLabel = 'paseo.parent-agent-id';
const notificationKey = 'utracode.notify';
const pendingKey = 'utracode.pendingMessages';
const readOnlyReminder = '\n\nKhông dùng các công cụ tương đương với: Write, Edit.';
// Prompt ghép lúc launch cho một agent bundled: câu nhắc `tools` + (codex) câu nhắc `disallowedTools`.
// Agent có references đi kèm thì prompt liệt kê tên tệp (không nhúng nội dung), nằm trước phần giới hạn công cụ.
const withRefs = (profile, prompt) => withReferenceList(prompt, profile.id, Object.keys(agentReferences[profile.id] ?? {}).sort());
const launched = (profile, provider, base = profile.systemPrompt) =>
  withToolRestrictions(base, { ...profile, provider, agentId: profile.id });

const codexSelection = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'low' };
const claudeSelection = { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
const workflowSelection = JSON.stringify(codexSelection);
// Kết quả review-verify khi chỉ chạy trục chất lượng (args.scope tự cấp, không spec, adversarial không đánh giá được gate):
// findings/refuted giữ nghĩa cũ, các trục còn lại báo riêng.
const qualityOnlyResult = (findings, adjudication, extra = {}) => ({
  findings, refuted: 0,
  spec: { status: 'no spec', reason: 'Không có args.spec và commit không nhắc issue/plan.', findings: [], refuted: 0 },
  adversarial: { status: 'skipped', reason: 'Không có thống kê diff (args.scope tự cấp): truyền args.adversarial=true để chạy.', findings: [], refuted: 0 },
  adjudication, deferred: [], ...extra,
});
const acceptF1 = (reason) => [{ id: 'F1', axis: 'quality', decision: 'Accept', reason }];
const workerModels = {
  codex: [
    { id: 'gpt-6.2-sol', thinkingOptionIds: ['low', 'medium', 'high'] },
    { id: 'gpt-6.2-astra', thinkingOptionIds: ['medium', 'high'] },
    { id: 'host-codex-model', thinkingOptionIds: ['host-codex-effort'] },
  ],
  claude: [
    { id: 'claude-sonnet-5-5', thinkingOptionIds: ['low', 'medium', 'high'] },
    { id: 'claude-opus-5-5', thinkingOptionIds: ['high'] },
    { id: 'claude-haiku-5-5', thinkingOptionIds: ['low'] },
    { id: 'host-claude-model', thinkingOptionIds: ['host-claude-effort'] },
  ],
};

function script(body) {
  return 'export const meta = { name: "Workflow test", description: "Test fixture", phases: [] };\n' + body;
}

function fakePaseo({
  waitForFinish = ({ prompt }) => ({ status: 'idle', lastMessage: prompt }),
  refresh = () => ({ agent: { status: 'idle' } }),
  archive = () => {},
  send = () => {},
  models = workerModels,
  availability = Object.keys(workerModels).map((provider) => ({ provider, available: true })),
  usage = Object.keys(workerModels).map((providerId) => ({
    providerId, status: 'available', windows: [{ usedPct: 25, remainingPct: 75 }],
  })),
} = {}) {
  const children = [];
  const notifications = [];
  const notification = Promise.withResolvers();
  const agents = new Map();
  const modelRequests = [];
  function register(agent) {
    const state = { agent: structuredClone(agent), entries: [], reads: [], refreshes: [] };
    agents.set(agent.id, state);
    return state;
  }
  register({ id: callerId, workspaceId, status: 'idle', metadata: {} });
  let maxActive = 0;
  let active = 0;

  const paseo = {
    providers: {
      async listAvailable() {
        return { providers: availability };
      },
      async listUsage() {
        return { providers: usage };
      },
      async listModels(provider) {
        modelRequests.push(provider);
        return { models: models[provider] ?? [], error: null };
      },
    },
    workspaces: {
      ref(id) {
        assert.equal(id, workspaceId);
        return { async refresh() { return null; }, agents: {
          async create(request) {
            const child = { request, waits: 0, refreshes: 0, retries: [], archives: 0 };
            children.push(child);
            const id = randomUUID();
            child.id = id;
            register({
              id, workspaceId, labels: request.parent ? { [parentLabel]: request.parent } : {},
              status: 'running', activeTurn: { turnId: 'initial-' + id, startedAt: null }, metadata: request.metadata,
            });
            if (!request.background) return paseo.agents.ref(id);
            maxActive = Math.max(maxActive, ++active);
            return {
              id,
              async waitForFinish(timeout) {
                child.waits++;
                return waitForFinish(request, child, timeout);
              },
              async refresh() {
                child.refreshes++;
                return refresh(request);
              },
              async send(message) {
                child.retries.push({ afterTurn: child.waits, message });
              },
              async archive() {
                await archive(request);
                child.archives++;
                active--;
              },
            };
          },
        } };
      },
    },
    agents: {
      async list() {
        return {
          entries: [...agents.values()].map(({ agent }) => ({ agent: structuredClone(agent) })),
          pageInfo: {},
        };
      },
      ref(reference) {
        const id = typeof reference === 'string' ? reference : reference.id;
        const state = agents.get(id);
        assert.ok(state, 'Unknown agent ' + id);
        return {
          id,
          async refresh() {
            state.refreshes.push(state.agent.status);
            return { agent: structuredClone(state.agent) };
          },
          async setMetadata(patch) {
            Object.assign(state.agent.metadata, structuredClone(patch));
          },
          timeline: {
            async refetch(options) {
              state.reads.push({ options, status: state.agent.status, entries: structuredClone(state.entries) });
              const end = options.direction === 'before' ? Number(options.cursor) : state.entries.length;
              const eligible = state.entries.slice(0, end);
              const turns = [...new Set(eligible.map(({ turnId }) => turnId))];
              const tail = new Set(turns.slice(-options.limit));
              const entries = options.wholeTurns
                ? eligible.filter(({ turnId }) => tail.has(turnId))
                : eligible.slice(-options.limit);
              const start = end - entries.length;
              return {
                agent: structuredClone(state.agent), entries: structuredClone(entries),
                hasOlder: start > 0, startCursor: String(start), epoch: id, error: null,
              };
            },
          },
          async send(text, options) {
            assert.match(text, /^\[UtraCode\] /);
            assert.match(options.messageId, uuid);
            assert.equal(options.activeTurnBehavior, 'queue');
            await send(id, text, options);
            notifications.push({ id, text, options });
            notification.resolve();
          },
        };
      },
    },
  };
  return {
    paseo, children, agents, register, notifications, modelRequests,
    notification: notification.promise, maxActive: () => maxActive,
  };
}

function run(fake, body, options = {}) {
  return runWorkflow({
    paseo: fake.paseo, callerId, workspaceId, runId,
    workflow: prepareWorkflow(script(body)),
    signal: new AbortController().signal,
    timeoutMs: 3_000,
    ...options,
  });
}

function assertNotification(fake, expectedRunId, value) {
  assert.equal(fake.notifications.length, 1);
  const [message] = fake.notifications;
  assert.equal(message.id, callerId);
  assert.equal(message.options.activeTurnBehavior, 'queue');
  assert.equal(message.options.messageId, expectedRunId);
  assert.ok(message.text.startsWith('[UtraCode] '));
  assert.ok(message.text.includes(expectedRunId));
  assert.ok(message.text.includes('Kết quả ' + JSON.stringify(value)));
}

test('pipeline advances a fast item while the slow item is still in stage one', async () => {
  const stageTwo = Promise.withResolvers();
  const events = [];
  const fake = fakePaseo({
    async waitForFinish({ prompt }) {
      events.push('start ' + prompt);
      if (prompt === 'first slow') await stageTwo.promise;
      if (prompt === 'second first fast') stageTwo.resolve();
      events.push('finish ' + prompt);
      return { status: 'idle', lastMessage: prompt };
    },
  });

  try {
    const result = await run(fake, `
      return pipeline(["slow", "fast"],
        (item) => agent("first " + item, ${workflowSelection}),
        (previous) => agent("second " + previous, ${workflowSelection}));
    `);
    assert.deepEqual(result, { value: ['second first slow', 'second first fast'], created: 4, spent: 0 });
    assert.ok(events.indexOf('finish first slow') > events.indexOf('start second first fast'));
    assertNotification(fake, runId, result.value);
  } finally {
    stageTwo.resolve();
  }
});

test('holds at most four agent slots through archive and creates at most 50 per run', async () => {
  const fake = fakePaseo({ archive: () => delay(10) });
  const result = await run(fake, `
    const first = await parallel(Array.from({ length: 50 }, (_, i) => () => agent("item " + i, ${workflowSelection})));
    const overflow = [];
    for (let i = 0; i < 5; i++) overflow.push(await agent("overflow " + i, ${workflowSelection}));
    return { first, overflow };
  `);

  // Hợp đồng O5: bước agent() trả null làm kết quả object thành partial kèm tên bước.
  assert.deepEqual(result, {
    value: {
      first: Array.from({ length: 50 }, (_, i) => 'item ' + i),
      overflow: Array(5).fill(null),
      status: 'partial',
      failedSteps: Array.from({ length: 5 }, (_, i) => ({ step: 'overflow ' + i, reason: 'agent() trả null' })),
    },
    created: 50,
    spent: 0,
  });
  assert.equal(fake.children.length, 50);
  assert.equal(fake.maxActive(), 4);
  for (const [index, child] of fake.children.entries()) {
    assert.equal(child.archives, 1);
    assert.equal(child.request.parent, callerId);
    assert.equal(child.request.background, true);
    assert.equal(child.request.config.modeId, modeIds.codex[agentProfiles.explorer.mode]);
    assert.equal(child.request.metadata[workerDepthKey], maxWorkerDepth);
    assert.deepEqual(child.request.metadata[workflowMetadataKey], { runId, key: String(index + 1) });
  }
});

test('agent error, closed snapshot and two failed schema retries all return null', async () => {
  const schema = {
    type: 'object',
    properties: { ok: { type: 'boolean' } },
    required: ['ok'],
  };
  const fake = fakePaseo({
    waitForFinish({ title }) {
      if (title === 'error') return { status: 'error', error: 'fixture failed' };
      return { status: 'idle', lastMessage: title === 'closed' ? 'completed' : '{"ok":"wrong type"}' };
    },
    refresh({ title }) {
      return { agent: { status: title === 'closed' ? 'closed' : 'idle' } };
    },
  });
  const result = await run(fake, `
    return [
      await agent("fail", { ...${workflowSelection}, label: "error" }),
      await agent("closed", { ...${workflowSelection}, label: "closed" }),
      await agent("validate", { ...${workflowSelection}, label: "schema", schema: args }),
    ];
  `, { args: schema });

  assert.deepEqual(result, { value: [null, null, null], created: 3, spent: 0 });
  const [errored, closed, invalid] = fake.children;
  assert.equal(errored.waits, 1);
  assert.equal(closed.refreshes, 1);
  assert.equal(invalid.waits, 3);
  assert.deepEqual(invalid.retries.map(({ afterTurn }) => afterTurn), [1, 2]);
  for (const { message } of invalid.retries) {
    assert.match(message, /không khớp schema/);
    assert.ok(message.includes(JSON.stringify(schema)));
  }
  assert.deepEqual(fake.children.map(({ archives }) => archives), [1, 1, 1]);
  assertNotification(fake, runId, result.value);
});

test('workflow VM hides host globals and rejects nondeterministic calls', async () => {
  const fake = fakePaseo();
  const result = await run(fake, `
    const failures = [() => Date.now(), () => Math.random(), () => new Date()].map((call) => {
      try {
        call();
        return null;
      } catch (error) {
        return error.message;
      }
    });
    return {
      globals: [typeof require, typeof process, typeof fetch],
      failures,
      explicitDate: new Date(args).toISOString(),
    };
  `, { args: '2026-01-02T00:00:00.000Z' });

  assert.deepEqual(result.value?.globals, ['undefined', 'undefined', 'undefined']);
  assert.equal(result.value.explicitDate, '2026-01-02T00:00:00.000Z');
  assert.equal(result.value.failures.length, 3);
  for (const message of result.value.failures) assert.match(message, /giá trị xác định/);
});

test('Node permission flags deny filesystem writes and child creation outside the VM', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-permissions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const target = join(directory, 'probe.txt');
  const child = spawnSync(process.execPath, [...sandboxFlags, '--input-type=commonjs', '--eval', `
    function probe(operation) {
      try {
        operation();
        return "allowed";
      } catch (error) {
        return error.code;
      }
    }
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    console.log(JSON.stringify({
      write: probe(() => fs.writeFileSync(process.argv[1], "probe")),
      spawn: probe(() => spawn(process.execPath, ["--eval", ""])),
    }));
  `, '--', target], {
    env: { ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 3_000,
  });

  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), {
    write: 'ERR_ACCESS_DENIED',
    spawn: 'ERR_ACCESS_DENIED',
  });
  assert.equal(existsSync(target), false);
});

test('budget reports spent tokens and rejects another agent after exhaustion', async () => {
  const fake = fakePaseo({
    waitForFinish: () => ({
      status: 'idle', lastMessage: 'finished',
      final: { lastUsage: { inputTokens: 4, outputTokens: 3 } },
    }),
  });
  const result = await run(fake, `
    const before = [budget.spent(), budget.remaining()];
    const first = await agent("charge the budget", ${workflowSelection});
    const after = [budget.spent(), budget.remaining()];
    const second = await agent("over budget", ${workflowSelection});
    return { before, first, after, second };
  `, { maxTokens: 7 });

  assert.deepEqual(result, {
    value: {
      before: [0, 7], first: 'finished', after: [7, 0], second: null,
      status: 'partial', failedSteps: [{ step: 'over budget', reason: 'agent() trả null' }],
    },
    created: 1,
    spent: 7,
  });
  assert.equal(fake.children.length, 1);
  assert.equal(fake.children[0].archives, 1);
});

test('open hook exposes run_workflow to Main and Worker 1 but no delegation tools to workflow agents', async (t) => {
  const hooks = new Map();
  t.after(contribute({
    handle() {},
    addHook(name, hook) {
      hooks.set(name, hook);
      return () => hooks.delete(name);
    },
  }));
  const fake = fakePaseo();
  const toolNames = async (metadata) => {
    const request = { workspaceId, metadata, purpose: 'interactive', tools: [] };
    const opened = await hooks.get('agent.open.before')({ request }, { paseo: fake.paseo });
    return opened.tools.map(({ name }) => name);
  };

  assert.ok((await toolNames({})).includes('run_workflow'));
  assert.ok((await toolNames({ [workerDepthKey]: 1 })).includes('run_workflow'));
  const tools = await toolNames({
    [workerDepthKey]: maxWorkerDepth,
    [workflowMetadataKey]: { runId, key: '1' },
  });
  for (const name of ['run_workflow', 'create_worker', 'create_workflow_maker']) {
    assert.ok(!tools.includes(name), name);
  }
});

test('run_workflow returns runId before sending its result to the caller', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-tool-'));
  const controller = new AbortController();
  const finish = Promise.withResolvers();
  t.after(async () => {
    controller.abort();
    finish.resolve();
    await rm(directory, { recursive: true, force: true });
  });
  const hooks = new Map();
  t.after(contribute({
    handle() {},
    addHook(name, hook) {
      hooks.set(name, hook);
      return () => hooks.delete(name);
    },
  }));
  const fake = fakePaseo({
    async waitForFinish({ prompt }) {
      await finish.promise;
      return { status: 'idle', lastMessage: prompt };
    },
  });
  const scriptPath = 'probe.workflow.js';
  await writeFile(join(directory, scriptPath), script(`return await agent(args, ${workflowSelection});`));
  const agent = { id: callerId, workspaceId, cwd: directory, metadata: {} };
  const request = { ...agent, purpose: 'interactive', tools: [] };
  const opened = await hooks.get('agent.open.before')({ request }, { paseo: fake.paseo });
  const tool = opened.tools.find(({ name }) => name === 'run_workflow');
  const response = await tool.execute(
    tool.input.parse({ scriptPath, args: 'tool result' }),
    { agent, paseo: fake.paseo, signal: controller.signal },
  );
  const id = response.structuredContent?.runId;
  assert.match(id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.ok(response.text.includes(id));
  assert.deepEqual(fake.notifications, []);
  finish.resolve();
  const deadline = new AbortController();
  try {
    await Promise.race([
      fake.notification,
      delay(3_000, undefined, { signal: deadline.signal }).then(() => {
        assert.fail('The caller did not receive a workflow result within 3 seconds');
      }),
    ]);
  } finally {
    deadline.abort();
  }
  await nextImmediate();
  assertNotification(fake, id, 'tool result');
  assert.equal(fake.children[0].archives, 1);
});

function pluginHooks(t) {
  const hooks = new Map();
  const dispose = contribute({
    handle() {},
    addHook(name, hook) {
      hooks.set(name, hook);
      return () => hooks.delete(name);
    },
  });
  let disposed = false;
  function stop() {
    if (disposed) return;
    disposed = true;
    dispose();
  }
  t.after(stop);
  return { hooks, stop };
}

async function execute(hooks, fake, agent, name, input) {
  const request = { ...structuredClone(agent), purpose: 'interactive', tools: [] };
  const opened = await hooks.get('agent.open.before')({ request }, { paseo: fake.paseo });
  const tool = opened.tools.find((entry) => entry.name === name);
  assert.ok(tool, 'Tool is unavailable: ' + name);
  return tool.execute(tool.input.parse(input), {
    agent, paseo: fake.paseo, signal: new AbortController().signal,
  });
}

test('workflow persists the complete 500 KiB IPC result before notifying and pages it by workspace', async (t) => {
  const id = randomUUID();
  const size = 500 * 1024;
  const marker = 'Tiếng Việt 🧪 " \\ \n \u0000';
  const sectionCount = 28;
  const sections = Array.from({ length: sectionCount }, (_, index) => `[${index}]${marker.repeat(512)}`).join('');
  const padding = size - Buffer.byteLength(JSON.stringify(sections));
  const expected = sections + 'Z'.repeat(padding);
  const json = JSON.stringify(expected);
  assert.equal(Buffer.byteLength(json), size);

  const path = join(runsRoot(), id, 'result.json');
  let saved;
  let metaAtSend;
  const fake = fakePaseo({
    async send() {
      saved = await readFile(path, 'utf8');
      metaAtSend = await readRun(id);
    },
  });
  const result = await run(fake, `
    const sections = Array.from({ length: args.sectionCount }, (_, index) => '[' + index + ']' + args.marker.repeat(512));
    return sections.join('') + 'Z'.repeat(args.padding);
  `, { runId: id, args: { sectionCount, marker, padding } });

  assert.ok(result.value === expected, result.error ?? 'IPC result differs from the ordered fixture');
  assert.ok(saved === json, 'Result file at notification time differs from the complete JSON');
  assert.equal(metaAtSend.status, 'done');
  assert.ok(metaAtSend.endedAt >= metaAtSend.startedAt);
  assert.equal(fake.notifications.length, 1);
  const [{ text, options }] = fake.notifications;
  assert.equal(options.messageId, id);
  const preview = text.split('\nKết quả ')[1].split('\nTệp kết quả')[0];
  assert.ok(preview.startsWith(json.slice(0, 4_000)));
  assert.ok(preview.length < 4_100);
  assert.ok(text.includes(`Tệp kết quả (${size} byte) ${path}`));
  assert.match(text, /read_workflow_result/);

  const { hooks } = pluginHooks(t);
  const agent = { id: callerId, workspaceId, cwd: tmpdir(), metadata: {} };
  const read = (input) => execute(hooks, fake, agent, 'read_workflow_result', { runId: id, ...input });
  const pageSize = 32 * 1024;
  const offsetAfterUnicode = json.indexOf('🧪', 16 * 1024) + '🧪'.length;
  for (const [input, offset, limit] of [
    [{}, 0, pageSize],
    [{ offset: offsetAfterUnicode, limit: 73 }, offsetAfterUnicode, 73],
    [{ offset: json.length - 9, limit: pageSize }, json.length - 9, pageSize],
  ]) {
    const page = await read(input);
    const end = Math.min(offset + limit, json.length);
    assert.ok(!page.isError, page.text);
    assert.equal(page.text, json.slice(offset, end));
    assert.deepEqual(page.structuredContent, {
      runId: id, offset, nextOffset: end < json.length ? end : null, totalLength: json.length,
      chunk: json.slice(offset, end),
    });
  }
  // Chỉ dùng structuredContent.chunk (như client MCP bỏ text) vẫn ghép lại đúng JSON đầy đủ.
  let joined = '';
  for (let next = 0; next !== null;) {
    const page = await read({ offset: next, limit: 5000 });
    assert.equal(page.structuredContent.chunk, page.text);
    joined += page.structuredContent.chunk;
    next = page.structuredContent.nextOffset;
  }
  assert.equal(joined, json);
  await assert.rejects(read({ limit: pageSize + 1 }), /32768/);

  const denied = await execute(hooks, fake, { ...agent, workspaceId: 'other-workspace' },
    'read_workflow_result', { runId: id });
  assert.deepEqual(denied, { isError: true, text: 'Không tìm thấy run trong workspace hiện tại.' });
});

test('workflow rejects IPC results over 8 MiB and persists failed before notifying', async () => {
  const id = randomUUID();
  let metaAtSend;
  const fake = fakePaseo({ async send() { metaAtSend = await readRun(id); } });
  // Each character is three UTF-8 bytes and one UTF-16 code unit.
  const result = await run(fake, 'return "界".repeat(args);', {
    runId: id, args: Math.ceil(8 * 1024 * 1024 / 3), timeoutMs: 10_000,
  });
  assert.deepEqual(result, { error: 'Kết quả workflow vượt giới hạn 8 MiB.', created: 0, spent: 0 });
  assert.equal(metaAtSend.status, 'failed');
  assert.equal(metaAtSend.error, result.error);
  assert.ok(metaAtSend.endedAt >= metaAtSend.startedAt);
  assert.equal(existsSync(join(runsRoot(), id, 'result.json')), false);
  assert.equal(fake.notifications.length, 1);
  assert.ok(fake.notifications[0].text.includes(result.error));
});

test('aborting an active workflow persists aborted without publishing a result', async (t) => {
  const id = randomUUID();
  const controller = new AbortController();
  const finish = Promise.withResolvers();
  t.after(() => {
    controller.abort();
    finish.resolve();
  });
  let waiting = false;
  const fake = fakePaseo({
    async waitForFinish() {
      waiting = true;
      await finish.promise;
      return { status: 'idle', lastMessage: 'finished' };
    },
  });
  const running = run(fake, `return await agent("wait for abort", ${workflowSelection});`, {
    runId: id, signal: controller.signal, timeoutMs: 10_000,
  });
  await until(() => waiting, 'workflow agent to start waiting');
  assert.equal((await readRun(id)).status, 'running');
  controller.abort();
  finish.resolve();

  const result = await running;
  const meta = await readRun(id);
  assert.match(result.error, /Plugin đã dừng/);
  assert.equal(meta.status, 'aborted');
  assert.equal(meta.error, result.error);
  assert.ok(meta.endedAt >= meta.startedAt);
  assert.equal(existsSync(join(runsRoot(), id, 'result.json')), false);
  assert.deepEqual(fake.notifications, []);
});

test('plugin startup marks abandoned runs interrupted and prunes expired runs from disk', async (t) => {
  const abandoned = randomUUID();
  const expired = randomUUID();
  const recent = randomUUID();
  for (const id of [abandoned, expired, recent]) {
    await createRun({ runId: id, workflow: 'Previous workflow', sourceHash: 'fixture', callerId, workspaceId });
  }
  const expiredMeta = await updateRun(expired, { status: 'done' });
  await updateRun(recent, { status: 'done' });
  const expiredDir = join(runsRoot(), expired);
  await writeFile(join(expiredDir, 'run.json'), JSON.stringify({
    ...expiredMeta, updatedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
  }));
  await writeFile(join(expiredDir, 'result.json'), JSON.stringify('expired result'));
  assert.equal((await readRun(abandoned)).status, 'running');
  assert.ok(existsSync(join(expiredDir, 'result.json')));

  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const agent = { id: callerId, workspaceId, cwd: tmpdir(), metadata: {} };
  // The registered tool waits for startup recovery and pruning before reading.
  const response = await execute(hooks, fake, agent, 'read_workflow_result', { runId: abandoned });
  assert.deepEqual(response, { isError: true, text: 'Run chưa có kết quả.' });
  const interrupted = await readRun(abandoned);
  assert.equal(interrupted.status, 'interrupted');
  assert.ok(interrupted.endedAt >= interrupted.startedAt);
  assert.equal((await readRun(recent)).status, 'done');
  assert.equal(existsSync(expiredDir), false);
});

function append(state, turnId, item) {
  const seq = state.entries.length + 1;
  state.entries.push({ seqStart: seq, seqEnd: seq, turnId, item });
}

function appendReceipt(state, turnId, { text, options }) {
  if (options.sourceAgentId) {
    append(state, turnId, {
      type: 'tool_call', name: 'agent_message', status: 'completed', error: null,
      callId: 'paseo-agent-message:' + options.messageId,
      agentMessage: { event: 'message', sender: { id: options.sourceAgentId }, text },
      detail: { type: 'plain_text', text, icon: 'bot' },
    });
  } else {
    append(state, turnId, { type: 'user_message', text, clientMessageId: options.messageId });
  }
}

function setTurn(state, turnId) {
  state.agent.status = turnId ? 'running' : 'idle';
  state.agent.activeTurn = turnId ? { turnId, startedAt: null } : null;
}

function messagesTo(fake, id, pattern) {
  return fake.notifications.filter((message) => message.id === id && pattern.test(message.text));
}

async function until(check, label, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await delay(10);
  }
  assert.fail('Timed out waiting for ' + label);
}

async function verifyWorkerWorkflow(t, deliveryFails = false) {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-worker-workflow-'));
  const { hooks } = pluginHooks(t);
  const firstAgentFinish = Promise.withResolvers();
  t.after(async () => {
    firstAgentFinish.resolve();
    await rm(directory, { recursive: true, force: true });
  });

  let workflowAgentFinished = false;
  let failedResultId;
  const fake = fakePaseo({
    async waitForFinish(_request, child) {
      if (child.waits === 1) {
        await firstAgentFinish.promise;
        return { status: 'permission' };
      }
      workflowAgentFinished = true;
      return { status: 'idle', lastMessage: 'workflow agent finished' };
    },
    refresh() {
      return workflowAgentFinished
        ? { agent: { status: 'idle' } }
        : { agent: { status: 'permission', pendingPermissions: [{ id: 'pending-1', name: 'Bash' }] } };
    },
    send(id, text, options) {
      if (id === workerId && deliveryFails && text.includes('đã hoàn thành')) {
        failedResultId = options.messageId;
        throw new Error('fixture: send failed');
      }
    },
  });
  const main = fake.register({ id: 'main', cwd: directory, workspaceId, status: 'idle', metadata: {} });
  const created = await execute(hooks, fake, main.agent, 'create_worker', {
    title: 'Worker test', task: 'Chạy workflow.', agent: 'explorer', ...codexSelection,
  });
  assert.ok(!created.isError, created.text);
  const [workerRequest] = fake.children;
  const workerId = workerRequest.id;
  const worker = fake.agents.get(workerId);
  worker.agent.cwd = directory;
  append(worker, 'initial-worker-turn', { type: 'assistant_message', text: 'Worker is waiting' });

  const scriptPath = 'worker-test.workflow.js';
  await writeFile(join(directory, scriptPath), script(`return agent("probe", { ...${workflowSelection}, agentType: "verifier" });`));
  const response = await execute(hooks, fake, worker.agent, 'run_workflow', { scriptPath });
  const id = response.structuredContent?.runId;
  assert.match(id, uuid);
  firstAgentFinish.resolve();

  await until(() => messagesTo(fake, 'main', /đang chờ duyệt quyền/)[0], 'workflow permission to Main');
  assert.equal(worker.reads.length, 0);
  assert.ok(!fake.notifications.some(({ text }) => text.includes('Worker is waiting')));
  const permission = await until(
    () => messagesTo(fake, workerId, /đang chờ duyệt quyền/)[0], 'workflow permission to Worker',
  );
  appendReceipt(worker, 'worker-permission-turn', permission);
  const child = fake.children[1];
  assert.equal(child.request.config.modeId, modeIds.codex[agentProfiles.verifier.mode]);
  assert.equal(child.request.config.systemPrompt, launched(agentProfiles.verifier, 'codex'));
  assert.equal(child.request.config.options, undefined);

  if (deliveryFails) {
    await until(() => failedResultId, 'failed workflow delivery');
    assert.equal(failedResultId, id);
    await until(
      () => !worker.agent.metadata[pendingKey]?.includes(failedResultId), 'failed result receipt removal',
    );
    assert.deepEqual(worker.agent.metadata[pendingKey], [permission.options.messageId]);
    setTurn(worker, null);
    const summary = await until(
      () => messagesTo(fake, 'main', /do lỗi gửi tin/)[0], 'workflow delivery failure to Main',
    );
    assert.match(summary.text, /chưa nhận được kết quả workflow do lỗi gửi tin/);
    assert.ok(summary.text.includes(id));
    assert.ok(!summary.text.includes('Worker is waiting'));
    assert.equal(messagesTo(fake, workerId, /đã hoàn thành/).length, 0);
    return;
  }

  const result = await until(
    () => messagesTo(fake, workerId, /đã hoàn thành/)[0], 'workflow result ACK',
  );
  assert.equal(result.options.messageId, id);
  setTurn(worker, null);
  await until(() => worker.reads.length, 'Worker timeline read after result ACK');
  await nextImmediate();
  assert.equal(messagesTo(fake, 'main', /đã hoàn thành/).length, 0);
  appendReceipt(worker, 'worker-result-turn', result);
  append(worker, 'worker-result-turn', { type: 'assistant_message', text: 'Worker processed workflow' });
  const summary = await until(
    () => messagesTo(fake, 'main', /đã hoàn thành/)[0], 'workflow completion to Main',
  );
  assert.match(summary.text, /Worker processed workflow/);
  assert.ok(!summary.text.includes('Worker is waiting'));
  await until(() => worker.agent.metadata[notificationKey]?.notified, 'workflow completion metadata');
  assert.deepEqual(worker.agent.metadata[pendingKey], []);
}

test('an idle Worker waits for the workflow result turn after queue ACK and Main sees permissions', (t) =>
  verifyWorkerWorkflow(t));

test('a failed workflow delivery reaches Main as an error instead of a stale completion', (t) => {
  t.mock.method(console, 'error', () => {});
  return verifyWorkerWorkflow(t, true);
});

async function verifyMemberReceipt(t, restoreAfterAck, missingReceipt = false) {
  let { hooks, stop } = pluginHooks(t);
  const fake = fakePaseo();
  const main = fake.register({ id: 'main', workspaceId, cwd: tmpdir(), status: 'idle', metadata: {} });
  const delegated = { title: 'Lead', task: 'Điều phối team.', agent: 'explorer', ...codexSelection };
  const leadResult = await execute(hooks, fake, main.agent, 'create_worker', delegated);
  assert.ok(!leadResult.isError, leadResult.text);
  const lead = fake.agents.get(fake.children[0].id);
  lead.agent.cwd = tmpdir();
  const memberResult = await execute(hooks, fake, lead.agent, 'create_worker', {
    ...delegated, title: 'Member', task: 'Kiểm tra phần việc.',
  });
  assert.ok(!memberResult.isError, memberResult.text);
  const member = fake.agents.get(fake.children[1].id);
  append(lead, 'old-lead-turn', { type: 'assistant_message', text: 'Old lead output' });
  append(member, 'member-turn', { type: 'assistant_message', text: 'Member output' });
  setTurn(member, null);

  const ack = await until(
    () => messagesTo(fake, lead.agent.id, /Member output/)[0], 'member send ACK',
  );
  assert.equal(ack.options.sourceAgentId, member.agent.id);
  assert.deepEqual(lead.agent.metadata[pendingKey], [ack.options.messageId]);
  await until(() => member.agent.metadata[notificationKey]?.notified, 'member notification metadata');

  const mainMessages = () => fake.notifications.filter(({ id }) => id === main.agent.id);
  const waitForTailRead = async (count) => {
    await until(() => lead.reads.length > count, 'lead timeline tail read');
    await nextImmediate();
    assert.deepEqual(lead.reads[count].options, { direction: 'tail', limit: 1, wholeTurns: true });
  };
  const beforeAckRead = lead.reads.length;
  setTurn(lead, null);
  await waitForTailRead(beforeAckRead);
  assert.equal(lead.reads[beforeAckRead].status, 'idle');
  assert.equal(lead.reads[beforeAckRead].entries.length, 1);
  assert.deepEqual(mainMessages(), []);

  if (missingReceipt) {
    const now = Date.now.bind(Date);
    t.mock.method(Date, 'now', () => now() + 121_000);
    const diagnostic = await until(() => mainMessages()[0], 'unverified receipt to Main');
    assert.match(diagnostic.text, /chưa xác minh được lượt xử lý tin/);
    assert.ok(diagnostic.text.includes(ack.options.messageId));
    assert.doesNotMatch(diagnostic.text, /đã hoàn thành|Old lead output/);
    await until(() => lead.agent.metadata[notificationKey]?.notified, 'terminal diagnostic');
    return;
  }

  if (restoreAfterAck) {
    stop();
    const metadata = structuredClone(lead.agent.metadata);
    ({ hooks, stop } = pluginHooks(t));
    assert.deepEqual(lead.agent.metadata, metadata);
    const beforeRestoreRead = lead.reads.length;
    await hooks.get('agent.turn.after')({}, { paseo: fake.paseo });
    await waitForTailRead(beforeRestoreRead);
    assert.deepEqual(mainMessages(), []);
    assert.deepEqual(lead.agent.metadata, metadata);
  }

  const beforeReceiptRead = lead.reads.length;
  appendReceipt(lead, undefined, ack);
  if (restoreAfterAck) lead.entries.at(-1).item.callId = 'provider-generated-id';
  await waitForTailRead(beforeReceiptRead);
  assert.deepEqual(mainMessages(), []);

  const resultTurn = 'lead-member-result-turn';
  lead.entries.at(-1).turnId = resultTurn;
  setTurn(lead, resultTurn);
  append(lead, resultTurn, { type: 'assistant_message', text: 'New lead output' });
  const beforeActiveRefresh = lead.refreshes.length;
  await until(() => lead.refreshes.slice(beforeActiveRefresh).includes('running'), 'active lead turn refresh');
  await nextImmediate();
  assert.deepEqual(mainMessages(), []);

  setTurn(lead, null);
  const summary = await until(() => mainMessages()[0], 'new lead output to Main');
  assert.match(summary.text, /New lead output/);
  assert.doesNotMatch(summary.text, /Old lead output/);
  assert.equal(summary.options.sourceAgentId, lead.agent.id);
  await until(() => lead.agent.metadata[notificationKey]?.notified, 'lead notification metadata');
  assert.deepEqual(lead.agent.metadata[pendingKey], []);
  assert.deepEqual(mainMessages(), [summary]);

  if (restoreAfterAck) {
    stop();
    ({ hooks } = pluginHooks(t));
    const reads = lead.reads.length;
    await hooks.get('agent.turn.after')({}, { paseo: fake.paseo });
    await nextImmediate();
    assert.equal(lead.reads.length, reads);
    assert.deepEqual(mainMessages(), [summary]);
  }
}

test('lead waits after member ACK for a receipt in a finished turn before notifying Main', (t) =>
  verifyMemberReceipt(t, false));

test('restored watcher honors member receipts and a notified lead does not report again', (t) =>
  verifyMemberReceipt(t, true));

test('unmatched receipt reports an idle lead as unverified before the six-hour deadline', (t) =>
  verifyMemberReceipt(t, false, true));

const workerInput = { title: 'Worker động', task: 'Kiểm tra phần việc.' };
function workerToolFixture(t) {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const create = (input, metadata = {}) =>
    execute(hooks, fake, { ...main, metadata }, 'create_worker', { ...workerInput, ...input });
  return { fake, create };
}

test('create_worker requires provider and model and returns the selection table', async (t) => {
  const { fake, create } = workerToolFixture(t);
  for (const input of [{}, { provider: 'codex' }, { model: 'gpt-6.2-sol' }]) {
    const result = await create(input);
    assert.equal(result.isError, true);
    for (const tier of ['Rẻ', 'Chuẩn', 'Mạnh']) {
      assert.ok(result.text.includes('| ' + tier + ' |'), result.text);
    }
  }
  assert.equal(fake.children.length, 0);
});

test('create_worker lists available models and effort options on validation errors', async (t) => {
  const { fake, create } = workerToolFixture(t);
  const unknown = await create({ provider: 'codex', model: 'unknown-model' });
  assert.equal(unknown.isError, true);
  for (const { id } of workerModels.codex) assert.ok(unknown.text.includes(id), unknown.text);

  const effort = await create({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'unknown-effort' });
  assert.equal(effort.isError, true);
  for (const id of workerModels.codex[0].thinkingOptionIds) assert.ok(effort.text.includes(id), effort.text);
  assert.equal(fake.children.length, 0);
  assert.deepEqual([...new Set(fake.modelRequests)], ['codex']);
});

test('create_worker launches Codex and Claude with provider-specific mode and selected effort', async (t) => {
  const { fake, create } = workerToolFixture(t);
  for (const { input, thinkingOptionId, modeId, parentDepth } of [
    {
      input: { provider: 'codex', model: 'gpt-6.2-sol' },
      thinkingOptionId: 'medium', modeId: 'auto-review', parentDepth: 0,
    },
    {
      input: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
      thinkingOptionId: 'high', modeId: 'auto', parentDepth: 1,
    },
  ]) {
    const result = await create(input, parentDepth ? { [workerDepthKey]: parentDepth } : {});
    assert.ok(!result.isError, result.text);
    const { request } = fake.children.at(-1);
    assert.equal(request.config.provider, input.provider + '/' + input.model);
    assert.equal(request.config.thinkingOptionId, thinkingOptionId);
    assert.equal(request.config.modeId, modeId);
    assert.equal(request.metadata[workerDepthKey], parentDepth + 1);
  }
  assert.equal(fake.children.length, 2);
  assert.deepEqual(fake.modelRequests, ['codex', 'claude']);
});

function assertHostChoices(text, provider) {
  for (const { id, thinkingOptionIds } of workerModels[provider]) {
    assert.ok(text.includes(`${id}: ${thinkingOptionIds.join(', ')}`), text);
  }
}

test('Codex launch carries a read-only role restriction in the system prompt', () => {
  const config = agentLaunchConfig({
    ...agentProfiles.explorer,
    provider: 'codex',
    model: 'gpt-6.2-sol',
    thinkingOptionId: 'low',
    modeId: 'auto-review',
  });
  assert.ok(config.systemPrompt.endsWith(readOnlyReminder));
  assert.equal(config.options?.disallowedTools, undefined);
});

test('workflow agent validates model and effort and applies the role across providers', async () => {
  const fake = fakePaseo();
  const result = await run(fake, `
    return [
      await agent("missing model", { provider: "codex", effort: args.codex.effort, agentType: "worker" }),
      await agent("missing effort", { model: args.qualifiedModel, agentType: "worker" }),
      await agent("Default explorer"),
      await agent("Verifier with custom effort", { agentType: "verifier", effort: "high" }),
      await agent("Codex verifier", {
        model: args.qualifiedModel, effort: args.codex.effort, agentType: "verifier",
      }),
      await agent("Claude verifier", { ...args.claude, agentType: "verifier" }),
    ];
  `, { args: {
    codex: codexSelection, claude: claudeSelection,
    qualifiedModel: codexSelection.provider + '/' + codexSelection.model,
  } });

  assert.deepEqual(result, { value: [null, null, 'Default explorer', 'Verifier with custom effort', 'Codex verifier', 'Claude verifier'], created: 4, spent: 0 });
  assertNotification(fake, runId, result.value);
  const { text } = fake.notifications[0];
  assert.match(text, /Agent 1: .*Cần truyền model/);
  assert.match(text, /Agent 2: .*Cần truyền effort/);
  assertHostChoices(text, 'codex');
  const configs = fake.children.map(({ request }) => request.config);
  assert.deepEqual(configs.slice(0, 2).map(({ provider, thinkingOptionId }) => [provider, thinkingOptionId]), [
    ['claude/claude-haiku-5-5', 'low'], ['codex/gpt-6.2-sol', 'high'],
  ]);
  assert.deepEqual(configs.slice(2), [
    {
      provider: 'codex/gpt-6.2-sol', thinkingOptionId: 'low', modeId: 'auto-review',
      systemPrompt: launched(agentProfiles.verifier, 'codex'), options: undefined,
    },
    {
      provider: 'claude/claude-sonnet-5-5', thinkingOptionId: 'high', modeId: 'auto',
      systemPrompt: launched(agentProfiles.verifier, 'claude'), options: roleOptions('claude', agentProfiles.verifier),
    },
  ]);
});

test('bundled review-verify rejects matching explicit providers before spawning', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const fake = fakePaseo();
  const result = await run(fake, '', { workflow, args: { reviewer: codexSelection, verifier: codexSelection } });
  assert.match(result.error, /provider khác reviewer/);
  assert.equal(fake.children.length, 0);
});

test('bundled review-verify uses separate selections for review and verification', async () => {
  const finding = { id: 'F1', severity: 'High', location: 'fixture.js', issue: 'Issue', evidence: 'Diff' };
  const fake = fakePaseo({
    waitForFinish({ title }) {
      const response = title === 'Review diff'
        ? { findings: [finding] }
        : { verdicts: [{ id: finding.id, verdict: 'confirmed', evidence: 'Test' }] };
      return { status: 'idle', lastMessage: JSON.stringify(response) };
    },
  });
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const result = await run(fake, '', {
    workflow, args: { scope: 'Phạm vi cố định', reviewer: claudeSelection, verifier: codexSelection },
  });

  assert.deepEqual(result, {
    value: qualityOnlyResult([{ ...finding, verdict: 'confirmed', verification: 'Test' }], acceptF1('Verifier xác nhận.')),
    created: 2, spent: 0,
  });
  const [reviewer, verifier] = fake.children.map(({ request }) => request);
  assert.equal(reviewer.config.provider, 'claude/claude-sonnet-5-5');
  assert.equal(reviewer.config.thinkingOptionId, 'high');
  assert.equal(reviewer.config.systemPrompt, launched(agentProfiles['code-reviewer'], 'claude'));
  assert.equal(verifier.config.provider, 'codex/gpt-6.2-sol');
  assert.equal(verifier.config.thinkingOptionId, 'low');
  assert.equal(verifier.config.systemPrompt, launched(agentProfiles.verifier, 'codex'));
  assert.ok(verifier.prompt.includes(JSON.stringify(finding)));

  const defaults = await run(fake, '', { workflow, args: { scope: 'Phạm vi cố định' } });
  assert.deepEqual(defaults, result);
  assert.deepEqual(fake.children.slice(2).map(({ request: { config } }) => [config.provider, config.thinkingOptionId]), [
    ['claude/claude-opus-5-5', 'high'], ['codex/gpt-6.2-sol', 'medium'],
  ]);
});

const scopeOk = {
  ok: true, base: 'main', mergeBase: 'a'.repeat(40), head: 'b'.repeat(40),
  commits: ['abc1234 feat: thêm tool', 'def5678 fix: sửa lỗi'], files: ['server/a.ts', 'test/a.test.mjs'],
  lines: 12, sensitive: false, sensitiveReason: '', specRefs: [], reason: '',
};
const reviewFinding = { id: 'F1', severity: 'High', location: 'server/a.ts', issue: 'Issue', evidence: 'Diff' };
function reviewVerifyFake(check) {
  return fakePaseo({
    waitForFinish({ title }) {
      const response = title === 'Kiểm tra phạm vi' ? check
        : title === 'Review diff' ? { findings: [reviewFinding] }
        : { verdicts: [{ id: 'F1', verdict: 'confirmed', evidence: 'Test' }] };
      return { status: 'idle', lastMessage: JSON.stringify(response) };
    },
  });
}

test('review-verify defaults to commits against main: a cheap check pins SHAs and reviewer and verifier read that range', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  for (const [args, base] of [[{}, 'main'], [{ base: 'origin/develop' }, 'origin/develop']]) {
    const fake = reviewVerifyFake({ ...scopeOk, base });
    const result = await run(fake, '', { workflow, args });
    assert.equal(result.value.findings.length, 1);
    assert.deepEqual(fake.children.map(({ request }) => request.title), ['Kiểm tra phạm vi', 'Review diff', 'Kiểm chứng batch']);
    const [check, reviewer, verifier] = fake.children.map(({ request }) => request);
    assert.match(check.prompt, new RegExp(`git merge-base "${base}" HEAD`));
    assert.match(check.prompt, new RegExp(`git diff --merge-base "${base}"`));
    assert.match(check.prompt, new RegExp(`"${base}\\.\\.HEAD"`));
    assert.match(check.config.provider, /^claude\/claude-haiku/);
    for (const { prompt } of [reviewer, verifier]) {
      assert.ok(prompt.includes(`git diff --merge-base ${base} ${scopeOk.head}`), prompt);
      assert.ok(prompt.includes(scopeOk.mergeBase));
      assert.ok(prompt.includes('abc1234 feat: thêm tool') && prompt.includes('server/a.ts'));
      assert.match(prompt, /không đọc working tree/);
    }
  }
});

test('review-verify stops before the reviewer when the base is wrong, the diff is empty or the check fails', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  for (const [name, check, reason] of [
    ['unknown base', { ...scopeOk, ok: false, commits: [], files: [], reason: 'Base "nope" không resolve được.' }, /nope/],
    ['empty diff', { ...scopeOk, ok: true, commits: [], files: [], reason: '' }, /Diff rỗng/],
    ['no files', { ...scopeOk, ok: true, files: [], reason: '' }, /Diff rỗng/],
    ['invalid check output', { ok: true }, /Không kiểm tra được phạm vi/],
  ]) {
    const fake = reviewVerifyFake(check);
    const result = await run(fake, '', { workflow, args: { base: 'nope' } });
    assert.equal(result.value.status, 'no_review', name);
    assert.equal(result.value.base, 'nope');
    assert.match(result.value.reason, reason, name);
    assert.equal(result.value.findings, undefined);
    assert.ok(fake.children.every(({ request }) => request.title === 'Kiểm tra phạm vi'), name);
  }
  const fake = reviewVerifyFake(scopeOk);
  for (const base of ['--output=/tmp/x', 'a..b', 'x; rm -rf /', 5]) {
    const result = await run(fake, '', { workflow, args: { base } });
    assert.match(result.error, /args\.base/);
  }
  assert.equal(fake.children.length, 0);
});

test('args.scope overrides the commit check', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const fake = reviewVerifyFake(scopeOk);
  await run(fake, '', { workflow, args: { scope: 'Chỉ tệp x.js' } });
  assert.deepEqual(fake.children.map(({ request }) => request.title), ['Review diff', 'Kiểm chứng batch']);
  assert.ok(fake.children[0].request.prompt.includes('Chỉ tệp x.js'));
});

// Ba trục review (chất lượng, Spec, adversarial): fake trả theo tiêu đề bước, trễ ngắn để các bước chồng lên nhau.
const qualityFinding = { id: 'F1', severity: 'Medium', location: 'server/a.ts:5', issue: 'Smell', evidence: 'Duplicated Code' };
const lowFinding = { id: 'F2', severity: 'Low', location: 'server/a.ts:9', issue: 'Tên mơ hồ', evidence: 'Mysterious Name' };
const specFinding = { id: '1', kind: 'MISSING', severity: 'High', location: 'không có trong diff', specQuote: 'R1: phải trả 400 khi rỗng', issue: 'Thiếu validate', evidence: 'Không có nhánh 400' };
const adversarialFinding = { id: '1', severity: 'Critical', category: 'Security', location: 'server/a.ts:7', attack: 'Bỏ qua auth', impact: 'Lộ dữ liệu', fix: 'Thêm kiểm tra' };
function axesFake({ check = scopeOk, quality = [qualityFinding], spec = { specFound: true, specSource: 'args.spec', findings: [specFinding] },
  adversarial = [adversarialFinding], verdicts = { F1: 'confirmed', 'S-1': 'confirmed', 'A-1': 'confirmed' } } = {}) {
  return fakePaseo({
    async waitForFinish({ title }) {
      await new Promise((resolve) => setTimeout(resolve, 15));
      const response = title === 'Kiểm tra phạm vi' ? check
        : title === 'Review diff' ? { findings: quality }
        : title === 'Review spec' ? spec
        : title === 'Review adversarial' ? { findings: adversarial }
        : { verdicts: Object.entries(verdicts).map(([id, verdict]) => ({ id, verdict, evidence: `E-${id}` })) };
      return { status: 'idle', lastMessage: JSON.stringify(response) };
    },
  });
}
const titles = (fake) => fake.children.map(({ request }) => request.title);

test('review-verify runs Spec, quality and adversarial in parallel and reports each axis separately', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const fake = axesFake({ quality: [qualityFinding, lowFinding], verdicts: { F1: 'confirmed', 'S-1': 'confirmed', 'A-1': 'uncertain' } });
  const result = await run(fake, '', { workflow, args: { scope: 'Phạm vi cố định', spec: 'R1: phải trả 400 khi rỗng', adversarial: true } });
  assert.deepEqual(titles(fake).sort(), ['Kiểm chứng batch', 'Review adversarial', 'Review diff', 'Review spec']);
  assert.equal(fake.maxActive(), 3, 'ba trục chạy chồng nhau');
  const { value } = result;
  // Trục chất lượng giữ nguyên nghĩa findings/refuted cũ, không lẫn finding của trục khác.
  assert.deepEqual(value.findings.map(({ id }) => id), ['F1']);
  assert.deepEqual(value.spec.findings, [{ ...specFinding, id: 'S-1', verdict: 'confirmed', verification: 'E-S-1' }]);
  assert.deepEqual(value.adversarial.findings.map(({ id, verdict }) => [id, verdict]), [['A-1', 'uncertain']]);
  assert.equal(value.spec.status, 'reviewed');
  // Adjudicate: confirmed → Accept; Critical chưa kiểm chứng → Accept; Low → Defer và nằm ngoài batch verify.
  assert.deepEqual(value.adjudication.map(({ id, decision }) => [id, decision]).sort(),
    [['A-1', 'Accept'], ['F1', 'Accept'], ['F2', 'Defer'], ['S-1', 'Accept']]);
  assert.deepEqual(value.deferred.map(({ id, axis }) => [id, axis]), [['F2', 'quality']]);
  // Một batch verify cho mọi finding từ Medium trở lên của cả ba trục, bởi provider khác reviewer.
  const verifiers = fake.children.filter(({ request }) => request.title === 'Kiểm chứng batch').map(({ request }) => request);
  assert.equal(verifiers.length, 1);
  assert.match(verifiers[0].config.provider, /^codex\//);
  for (const id of ['F1', 'S-1', 'A-1']) assert.ok(verifiers[0].prompt.includes(`"id":"${id}"`), id);
  assert.ok(verifiers[0].prompt.includes('Spec: \\"R1: phải trả 400 khi rỗng\\"'));
  assert.ok(!verifiers[0].prompt.includes('"id":"F2"'), 'Low không qua verifier');
  assert.match(fake.children.find(({ request }) => request.title === 'Review spec').request.prompt, /R1: phải trả 400 khi rỗng/);
});

test('review-verify skips the Spec axis with "no spec" and does not call a spec agent', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  for (const [name, check, args, spec] of [
    ['no spec anywhere', scopeOk, {}, undefined],
    ['spec found in commits', { ...scopeOk, specRefs: ['#12', 'plans/x/phase-04.md'] }, {}, { specFound: true, specSource: '#12', findings: [specFinding] }],
    ['commit refs unreadable', { ...scopeOk, specRefs: ['#99'] }, {}, { specFound: false, specSource: '#99', findings: [] }],
  ]) {
    const fake = axesFake({ check, spec, adversarial: [] });
    const { value } = await run(fake, '', { workflow, args });
    if (!spec) {
      assert.ok(!titles(fake).includes('Review spec'), name);
      assert.deepEqual(value.spec, { status: 'no spec', reason: 'Không có args.spec và commit không nhắc issue/plan.', findings: [], refuted: 0 }, name);
    } else {
      assert.ok(titles(fake).includes('Review spec'), name);
      const prompt = fake.children.find(({ request }) => request.title === 'Review spec').request.prompt;
      assert.match(prompt, /#12|#99/, name);
      if (spec.specFound) assert.equal(value.spec.status, 'reviewed', name);
      else assert.deepEqual([value.spec.status, value.spec.findings], ['no spec', []], name);
    }
  }
  const fake = axesFake();
  for (const spec of [5, {}]) assert.match((await run(fake, '', { workflow, args: { spec } })).error, /args\.spec/);
  assert.equal(fake.children.length, 0);
});

test('review-verify scope gate skips adversarial for a small diff and keeps it for auth, deps, schema or size', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const small = { ...scopeOk, files: ['server/a.ts', 'test/a.test.mjs'], lines: 30 };
  for (const [name, check, args, runs] of [
    ['≤2 tệp, ≤30 dòng, không nhạy cảm', small, {}, false],
    ['3 tệp', { ...small, files: ['a.ts', 'b.ts', 'c.ts'] }, {}, true],
    ['31 dòng', { ...small, lines: 31 }, {}, true],
    ['đường dẫn auth', { ...small, files: ['server/auth/login.ts'] }, {}, true],
    ['package.json', { ...small, files: ['package.json'] }, {}, true],
    ['lockfile', { ...small, files: ['pnpm-lock.yaml'] }, {}, true],
    ['migration/schema', { ...small, files: ['db/migrations/001.sql'] }, {}, true],
    ['agent báo nhạy cảm (env, route)', { ...small, sensitive: true, sensitiveReason: 'thêm route API' }, {}, true],
    ['args.adversarial=false ép bỏ diff nhỏ', small, { adversarial: false }, false],
    ['args.adversarial=false không bỏ qua diff đụng auth', { ...small, files: ['server/auth/login.ts'] }, { adversarial: false }, true],
    ['args.adversarial=true ép chạy', small, { adversarial: true }, true],
  ]) {
    const fake = axesFake({ check });
    const { value } = await run(fake, '', { workflow, args });
    assert.equal(titles(fake).includes('Review adversarial'), runs, name);
    assert.equal(value.adversarial.status, runs ? 'reviewed' : 'skipped', name);
    if (!runs && !Object.keys(args).length) assert.match(value.adversarial.reason, /below threshold/, name);
  }
  const fake = axesFake();
  assert.match((await run(fake, '', { workflow, args: { adversarial: 'yes' } })).error, /args\.adversarial/);
});

test('review-verify keeps Spec and adversarial results when the quality axis fails, and gives the verifier the spec', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const fake = fakePaseo({
    waitForFinish({ title }) {
      const response = title === 'Review spec' ? { specFound: true, specSource: 'args.spec', findings: [specFinding] }
        : title === 'Review adversarial' ? { findings: [adversarialFinding] }
        : title === 'Review diff' ? { nope: true }
        : { verdicts: [{ id: 'S-1', verdict: 'confirmed', evidence: 'ok' }, { id: 'A-1', verdict: 'confirmed', evidence: 'ok' }] };
      return { status: 'idle', lastMessage: JSON.stringify(response) };
    },
  });
  const { value } = await run(fake, '', { workflow, args: { scope: 'x', spec: 'Điều kiện R1 đầy đủ', adversarial: true } });
  assert.equal(value.quality.status, 'failed');
  assert.deepEqual([value.spec.findings.map(({ id }) => id), value.adversarial.findings.map(({ id }) => id)], [['S-1'], ['A-1']]);
  const verifier = fake.children.find(({ request }) => request.title === 'Kiểm chứng batch').request;
  assert.ok(verifier.prompt.includes('Điều kiện R1 đầy đủ'));
  const none = fakePaseo({ waitForFinish: () => ({ status: 'idle', lastMessage: '{}' }) });
  // Cả ba trục lỗi: không được trả null như thể hoàn thành (O5), phải là failed kèm tên bước.
  const allFailed = (await run(none, '', { workflow, args: { scope: 'x' } })).value;
  assert.equal(allFailed.status, 'failed');
  assert.match(allFailed.reason, /chưa review xong/);
  assert.ok(allFailed.failedSteps.some(({ step }) => step.startsWith('Review diff')), JSON.stringify(allFailed.failedSteps));
});

test('review-verify scope check reads the diff between the pinned refs, not the working tree', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const fake = axesFake();
  await run(fake, '', { workflow, args: {} });
  const prompt = fake.children[0].request.prompt;
  assert.match(prompt, /git diff --merge-base "main" HEAD --name-only/);
  assert.match(prompt, /git diff --merge-base "main" HEAD --numstat/);
});

test('review-verify drops refuted findings per axis and defers an unverified Medium', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const fake = axesFake({ verdicts: { F1: 'uncertain', 'S-1': 'refuted' }, adversarial: [] });
  const { value } = await run(fake, '', { workflow, args: { scope: 'x', spec: 'R1' } });
  assert.deepEqual(value.findings.map(({ id, verdict }) => [id, verdict]), [['F1', 'uncertain']]);
  assert.deepEqual([value.spec.findings, value.spec.refuted], [[], 1]);
  assert.deepEqual(value.adjudication.map(({ id, decision }) => [id, decision]),
    [['F1', 'Defer'], ['S-1', 'Reject']]);
});

test('create_worker uses specialist defaults and accepts partial overrides', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-dedicated-agent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: directory, metadata: {} };
  await writeFile(join(directory, 'review.md'), [
    '---', 'agent: code-reviewer', 'team:', '  - agent: verifier',
    '    role: Verify findings', '    when: Findings need verification', '---', 'Review the changes.',
  ].join('\n'));

  for (const { input, role, selection, mode, options } of [
    { input: { workflow: 'review.md', agent: 'verifier' }, role: 'verifier',
      selection: codexSelection, mode: 'auto-review', options: undefined },
    { input: { workflow: 'review.md' }, role: 'code-reviewer',
      selection: claudeSelection, mode: 'auto', options: roleOptions('claude', agentProfiles['code-reviewer']) },
  ]) {
    const create = (fields) => execute(hooks, fake, main, 'create_worker', {
      ...workerInput, ...input, ...fields,
    });
    const { provider, model, effort } = selection;
    const count = fake.children.length;
    const defaults = await create({});
    assert.ok(!defaults.isError, defaults.text);
    const defaultProfile = agentProfiles[role];
    const defaultConfig = fake.children.at(-1).request.config;
    // Mặc định là tên dòng; Worker chạy ID mới nhất của dòng đó trên host giả.
    assert.equal(defaultConfig.provider, role === 'verifier' ? 'codex/gpt-6.2-sol' : 'claude/claude-opus-5-5');
    assert.equal(defaultConfig.thinkingOptionId, defaultProfile.effort);

    const result = await create({ model, effort });
    assert.ok(!result.isError, result.text);
    assert.equal(fake.children.length, count + 2);
    const { config, prompt } = fake.children.at(-1).request;
    assert.deepEqual(config, {
      provider: provider + '/' + model,
      thinkingOptionId: effort,
      modeId: mode,
      options,
      systemPrompt: launched(agentProfiles[role], provider, withRefs(agentProfiles[role], workerSystemPrompt(agentProfiles[role]))),
    });
    if (role === 'code-reviewer') assert.match(prompt, /Verify findings/);
  }
  assert.deepEqual(fake.modelRequests, ['codex', 'claude']);
});

test('create_workflow_maker uses defaults and accepts an effort override', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const create = (selection) => execute(hooks, fake, main, 'create_workflow_maker', {
    task: 'Chọn workflow.', ...selection,
  });
  const { provider, model, effort } = claudeSelection;
  const defaults = await create({});
  assert.ok(!defaults.isError, defaults.text);
  assert.equal(fake.children[0].request.config.provider, provider + '/' + model);
  assert.equal(fake.children[0].request.config.thinkingOptionId, 'medium');

  const result = await create({ effort });
  assert.ok(!result.isError, result.text);
  const { request } = fake.children.at(-1);
  assert.equal(request.config.provider, provider + '/' + model);
  assert.equal(request.config.thinkingOptionId, effort);
  assert.equal(request.config.modeId, 'auto');
  assert.equal(request.config.systemPrompt, launched(workflowMaker, 'claude'));
});


const customAgent = {
  id: 'data-analyst', name: 'Data Analyst', notes: 'Phân tích dữ liệu.', mode: 'default',
  disallowedTools: ['Write'], systemPrompt: '# Analyst\n\nChỉ đọc dữ liệu.',
};

async function hostLibrary(t) {
  // contribute() and this library share the isolated daemon home from isolate-home.mjs.
  const library = createLibrary();
  t.after(() => rm(library.dataDir, { recursive: true, force: true }));
  await library.agents.save(customAgent, false);
  await library.workflows.save({
    kind: 'guide', id: 'triage', description: 'Phân loại issue.', agent: customAgent.id,
    team: [{ agent: 'verifier', role: 'Kiểm chứng kết luận', when: 'có kết luận cần kiểm' }],
    content: 'Đọc issue rồi phân loại.',
  }, false);
  return library;
}

test('create_worker and read_workflow use agents and workflows saved on the host', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-custom-library-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const library = await hostLibrary(t);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: directory, metadata: {} };
  const create = (input) => execute(hooks, fake, main, 'create_worker', { ...workerInput, ...claudeSelection, ...input });
  const expectedConfig = {
    provider: 'claude/claude-sonnet-5-5', thinkingOptionId: 'high', modeId: 'default',
    options: { disallowedTools: ['Write'] }, systemPrompt: workerSystemPrompt(customAgent),
  };

  for (const [fields, error] of [
    [{}, /Cần truyền provider và model/],
    [{ provider: 'claude' }, /Cần truyền model/],
    [{ provider: 'claude', model: claudeSelection.model }, /Cần truyền effort/],
  ]) {
    const result = await execute(hooks, fake, main, 'create_worker', { ...workerInput, agent: customAgent.id, ...fields });
    assert.equal(result.isError, true);
    assert.match(result.text, error);
  }
  assert.equal(fake.children.length, 0);

  // Both the utracode: reference and the bare ID reach the host workflow and its custom lead.
  for (const workflow of ['utracode:triage', 'triage']) {
    const result = await create({ workflow });
    assert.ok(!result.isError, result.text);
    const { config, prompt } = fake.children.at(-1).request;
    assert.deepEqual(config, expectedConfig);
    assert.match(prompt, /## Workflow utracode:triage\n\nĐọc issue rồi phân loại\./);
    assert.match(prompt, /`verifier` — Kiểm chứng kết luận/);
  }
  assert.deepEqual((await create({ agent: customAgent.id })).isError, undefined);
  assert.deepEqual(fake.children.at(-1).request.config, expectedConfig);

  // A custom definition overrides the bundled agent with the same ID.
  await library.agents.save({ ...customAgent, id: 'refactorer', mode: 'auto', disallowedTools: [] }, false);
  assert.ok(!(await create({ agent: 'refactorer' })).isError);
  assert.equal(fake.children.at(-1).request.config.systemPrompt, workerSystemPrompt({ ...customAgent, id: 'refactorer' }));

  // The repo layer wins over the host, and a repo file cannot grant bypass.
  const repoAgent = (mode) => `---\nname: explorer\ndescription: Repo\nmode: ${mode}\n---\n\nRepo explorer.\n`;
  await mkdir(join(directory, '.utracode', 'agents', 'explorer'), { recursive: true });
  await mkdir(join(directory, '.utracode', 'workflows'), { recursive: true });
  await writeFile(join(directory, '.utracode', 'agents', 'explorer', 'AGENT.md'), repoAgent('auto'));
  assert.ok(!(await create({ agent: 'explorer' })).isError);
  assert.ok(fake.children.at(-1).request.config.systemPrompt.startsWith('Repo explorer.\n\n'));
  await writeFile(join(directory, '.utracode', 'agents', 'explorer', 'AGENT.md'), repoAgent('bypass'));
  const children = fake.children.length;
  const rejected = await create({ agent: 'explorer' });
  assert.equal(rejected.isError, true);
  assert.match(rejected.text, /không được dùng mode bypass/);
  assert.equal(fake.children.length, children);

  await writeFile(
    join(directory, '.utracode', 'workflows', 'triage.md'),
    '---\ndescription: Repo triage\nagent: verifier\n---\n\nRepo steps.\n',
  );
  assert.ok(!(await create({ workflow: 'triage' })).isError);
  const repoRequest = fake.children.at(-1).request;
  assert.match(repoRequest.prompt, /Đọc và áp dụng `\.utracode\/workflows\/triage\.md`/);
  assert.equal(repoRequest.config.systemPrompt, launched(agentProfiles.verifier, 'claude', workerSystemPrompt(agentProfiles.verifier)));

  const missing = await create({ workflow: 'utracode:missing' });
  assert.equal(missing.isError, true);

  // A host workflow whose lead was deleted reports the gap instead of running as a dynamic Worker.
  await library.workflows.save({
    kind: 'guide', id: 'orphan', description: 'Mồ côi.', agent: customAgent.id, team: [], content: 'Bước.',
  }, false);
  await library.agents.remove(customAgent.id);
  const beforeOrphan = fake.children.length;
  const orphan = await create({ workflow: 'utracode:orphan' });
  assert.equal(orphan.isError, true);
  assert.match(orphan.text, /agent "data-analyst" nhưng agent này không còn trên host/);
  assert.equal(fake.children.length, beforeOrphan);
  assert.ok(!(await create({ workflow: 'utracode:orphan', agent: 'verifier' })).isError);
  const listed = await execute(hooks, fake, main, 'read_workflow', {});
  assert.match(listed.text, /^- triage — Phân loại issue\.$/m);
  assert.match(listed.text, /^- code-review — /m);
  assert.match(listed.text, /^- utracode:review-verify — /m);
  assert.match((await execute(hooks, fake, main, 'read_workflow', { id: 'triage' })).text, /Đọc issue rồi phân loại\./);
});

test('run_workflow loads a host script and gives its agents custom roles', async (t) => {
  const library = await hostLibrary(t);
  await library.workflows.save({
    kind: 'script', id: 'analyze',
    content: script(`return await agent("Phân tích", { agentType: "data-analyst", ...${workflowSelection} });`),
  }, false);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  fake.register({ id: 'main', status: 'idle', metadata: {} });
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const result = await execute(hooks, fake, main, 'run_workflow', { name: 'utracode:analyze' });
  assert.ok(!result.isError, result.text);
  await fake.notification;
  const [{ request }] = fake.children;
  assert.equal(request.config.modeId, modeIds.codex.default);
  assert.ok(request.config.systemPrompt.startsWith(customAgent.systemPrompt));
});

test('agents created from a custom host profile start at depth 1', async (t) => {
  await hostLibrary(t);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const create = (systemPrompt) => hooks.get('agent.create.before')(
    { request: { config: { systemPrompt }, metadata: {} } }, { paseo: fake.paseo },
  );
  const specialist = await create(workerSystemPrompt(customAgent));
  assert.equal(specialist.metadata[workerDepthKey], 1);
  assert.equal(await create(`${customAgent.systemPrompt}\n\nKhác.`), undefined);
  assert.ok(workerSystemPrompt(customAgent).includes(workerHandoff));
});


test('missing workflow default selects a same-provider model and ranks model and effort choices', async (t) => {
  const first = { id: 'first', thinkingOptionIds: ['high', 'medium', 'low'] };
  const preferred = { id: 'preferred', isDefault: true };
  for (const { name, models, model, effort } of [
    {
      name: 'default model wins and a supported original effort is retained',
      models: [first, { ...preferred, thinkingOptions: [{ id: 'medium', isDefault: true }, { id: 'low' }] }],
      model: 'preferred', effort: 'low',
    },
    {
      name: 'default effort wins over medium when original effort is unavailable',
      models: [first, { ...preferred, thinkingOptions: [{ id: 'medium' }, { id: 'high', isDefault: true }] }],
      model: 'preferred', effort: 'high',
    },
    {
      name: 'first model wins without a default and medium wins without an effort default',
      models: [{ ...first, thinkingOptionIds: ['high', 'medium'] }, { id: 'second', thinkingOptionIds: ['low'] }],
      model: 'first', effort: 'medium',
    },
    {
      name: 'first effort wins without a supported original, default or medium',
      models: [{ ...first, thinkingOptionIds: ['high', 'extra'] }],
      model: 'first', effort: 'high',
    },
  ]) {
    await t.test(name, async () => {
      const fake = fakePaseo({
        models: { ...workerModels, claude: models, codex: [{ ...workerModels.codex[0], isDefault: true }] },
      });
      const result = await run(fake, 'return await agent("Explore");');

      assert.deepEqual(result, { value: 'Explore', created: 1, spent: 0 });
      const [{ request: { config } }] = fake.children;
      assert.equal(config.provider, 'claude/' + model);
      assert.equal(config.thinkingOptionId, effort);
      assert.deepEqual(fake.modelRequests, ['claude']);
      assert.ok(fake.notifications[0].text.includes(
        `Đã dùng claude/${model} thay cho claude/haiku vì Model "haiku" không hợp lệ`,
      ));
    });
  }
});

test('workflow default switches providers on unavailability or exhausted quota', async (t) => {
  for (const { name, options, reason } of [
    {
      name: 'unavailable',
      options: { availability: [{ provider: 'claude', available: false }, { provider: 'codex', available: true }] },
      reason: 'không khả dụng',
    },
    {
      name: 'exhausted quota window',
      options: { usage: [{ providerId: 'claude', status: 'available', windows: [{ usedPct: 100, remainingPct: 0 }] }] },
      reason: 'đã hết quota',
    },
    {
      name: 'exhausted quota balance',
      options: { usage: [{ providerId: 'claude', status: 'available', windows: [], balances: [{ remaining: 0 }] }] },
      reason: 'đã hết quota',
    },
  ]) {
    await t.test(name, async () => {
      const fake = fakePaseo(options);
      const result = await run(fake, 'return await agent("Explore");');

      assert.deepEqual(result, { value: 'Explore', created: 1, spent: 0 });
      assert.deepEqual(fake.modelRequests, ['codex']);
      assert.equal(fake.children[0].request.config.provider, 'codex/gpt-6.2-sol');
      assert.ok(fake.notifications[0].text.includes(
        `Đã dùng codex/gpt-6.2-sol thay cho claude/haiku vì provider claude ${reason}`,
      ));
    });
  }
});

test('provider limit matching accepts human messages and provider error codes', () => {
  for (const error of [
    'HTTP 429', 'Rate limit reached', 'exceeded your current quota', 'usage limit',
    'rate_limit_exceeded', 'insufficient_quota', 'usage_limit_reached', 'overloaded_error', 'RESOURCE_EXHAUSTED',
  ]) assert.equal(isModelLimitError(error), true, error);
  for (const error of [null, 'HTTP 500', 'bad authentication', 'ref 42901', 'notarate_limit', 'unquoted']) {
    assert.equal(isModelLimitError(error), false, String(error));
  }
});

test('a successful workflow agent answer survives an earlier provider error', async () => {
  const fake = fakePaseo({
    waitForFinish: () => ({ status: 'idle', lastMessage: 'Completed' }),
    refresh: () => ({ agent: { status: 'idle', lastError: 'rate_limit_exceeded' } }),
  });
  const result = await run(fake, 'return await agent("Explore");');

  assert.deepEqual(result, { value: 'Completed', created: 1, spent: 0 });
  assert.doesNotMatch(fake.notifications[0].text, /Đã dùng/);
});

test('workflow agent retries a default model once on 429 and archives both attempts', async (t) => {
  for (const secondFails of [false, true]) {
    await t.test(secondFails ? 'second 429 ends the call' : 'retry returns an answer', async () => {
      const fake = fakePaseo({
        waitForFinish(request) {
          const failed = request.config.provider === 'claude/claude-haiku-5-5' || secondFails;
          return failed ? { status: 'error' } : { status: 'idle', lastMessage: 'Recovered' };
        },
        refresh(request) {
          const failed = request.config.provider === 'claude/claude-haiku-5-5' || secondFails;
          return { agent: { status: 'idle', lastError: failed ? 'HTTP 429 Too Many Requests' : null } };
        },
      });
      const result = await run(fake, 'return await agent("Explore");');

      assert.deepEqual(result, { value: secondFails ? null : 'Recovered', created: 2, spent: 0 });
      assert.deepEqual(fake.children.map(({ request, archives, waits, retries }) =>
        [request.config.provider, archives, waits, retries]), [
        ['claude/claude-haiku-5-5', 1, 1, []],
        ['claude/claude-sonnet-5-5', 1, 1, []],
      ]);
      assert.match(fake.notifications[0].text, /Đã dùng claude\/claude-sonnet-5-5 thay cho claude\/claude-haiku-5-5 vì HTTP 429/);
    });
  }
});

test('workflow agent keeps explicit model selection on validation and 429 errors', async () => {
  const fake = fakePaseo({ waitForFinish: () => ({ status: 'error', error: 'HTTP 429' }) });
  const result = await run(fake, `
    return [
      await agent("Missing explicit model", { provider: "claude", model: "missing", effort: "low" }),
      await agent("Explicit model matches the default", { model: "claude/claude-haiku-5-5" }),
      await agent("Explicit provider matches the default", { provider: "claude" }),
    ];
  `);

  assert.deepEqual(result, { value: [null, null, null], created: 2, spent: 0 });
  assert.deepEqual(fake.children.map(({ request, archives }) => [request.config.provider, archives]), [
    ['claude/claude-haiku-5-5', 1],
    ['claude/claude-haiku-5-5', 1],
  ]);
  const { text } = fake.notifications[0];
  assert.match(text, /Model "missing" không hợp lệ/);
  assert.match(text, /HTTP 429/);
  assert.doesNotMatch(text, /Đã dùng/);
});

test('workflow launch rejects another provider without a model and conflicting model prefixes', async () => {
  const fake = fakePaseo();
  const result = await run(fake, `
    return [
      await agent("Missing model override", { provider: "codex" }),
      await agent("Conflicting model prefix", { provider: "codex", model: "claude/claude-haiku-5-5" }),
    ];
  `);

  assert.deepEqual(result, { value: [null, null], created: 0, spent: 0 });
  assert.deepEqual(fake.modelRequests, []);
  assert.match(fake.notifications[0].text, /Cần truyền model cho provider codex/);
  assert.match(fake.notifications[0].text, /Provider "codex" mâu thuẫn với tiền tố "claude"/);
});

test('create_worker reports a 429 to Main with a model suggestion and creates no replacement', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const { agent: main } = fake.register({ id: 'main', workspaceId, cwd: tmpdir(), status: 'idle', metadata: {} });
  const result = await execute(hooks, fake, main, 'create_worker', { ...workerInput, agent: 'explorer' });
  assert.ok(!result.isError, result.text);
  const [child] = fake.children;
  assert.equal(child.request.config.provider, 'claude/claude-haiku-5-5');
  const worker = fake.agents.get(child.id);
  setTurn(worker, null);
  worker.agent.status = 'error';
  worker.agent.lastError = 'HTTP 429 Too Many Requests';

  const summary = await until(() => messagesTo(fake, main.id, /HTTP 429/)[0], 'worker rate-limit notification');
  await until(() => worker.agent.metadata[notificationKey]?.notified, 'worker notification metadata');
  assert.deepEqual(fake.notifications, [summary]);
  assert.equal(summary.options.sourceAgentId, child.id);
  assert.match(summary.text, /Model dự phòng được đề xuất: claude\/claude-sonnet-5-5, effort low/);
  assert.equal(fake.children.length, 1);
  assert.equal(child.archives, 0);
});

test('bundled review-verify avoids the reviewer provider: switches providers, else verifies on the same one and says so', async (t) => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const finding = { id: 'F1', severity: 'High', location: 'fixture.js', issue: 'Issue', evidence: 'Diff' };
  const confirmed = { ...finding, verdict: 'confirmed', verification: 'Đã kiểm chứng' };
  const uncertain = { ...finding, verdict: 'uncertain', verification: null };
  const sameProviderNote = /Kiểm chứng cùng provider \((codex|claude)\)/;
  const codexReviewer = async (id) => id === 'code-reviewer' ? { ...agentProfiles[id], ...codexSelection } : agentProfiles[id];
  for (const { name, args = {}, models, resolveAgent, launches, limitReviewer, value, same } of [
    {
      name: 'same profile default provider: verifier switches to the other provider default model',
      resolveAgent: codexReviewer,
      launches: ['codex/gpt-6.2-sol', 'claude/claude-sonnet-5-5'],
      value: qualityOnlyResult([confirmed], acceptF1('Verifier xác nhận.')),
    },
    {
      name: 'reviewer falls back to the verifier default provider and the other provider is unavailable: same-provider verification is flagged',
      models: { ...workerModels, claude: [] },
      // Verifier cùng provider không dùng lại model của reviewer khi host còn model khác.
      launches: ['codex/gpt-6.2-sol', 'codex/gpt-6.2-astra'],
      same: 'codex',
    },
    {
      name: 'reviewer retries on the verifier default provider: verifier moves to the provider reviewer left',
      models: { ...workerModels, claude: [workerModels.claude[1]] },
      launches: ['claude/claude-opus-5-5', 'codex/gpt-6.2-sol', 'claude/claude-opus-5-5'],
      limitReviewer: true,
      value: qualityOnlyResult([confirmed], acceptF1('Verifier xác nhận.')),
    },
    {
      name: 'verifier default provider has no model and the fallback would reuse the reviewer provider: same-provider verification is flagged',
      models: { ...workerModels, codex: [] },
      launches: ['claude/claude-opus-5-5', 'claude/claude-sonnet-5-5'],
      same: 'claude',
    },
    {
      name: 'an explicit verifier provider equal to the effective reviewer provider stays an error (no spawn)',
      args: { verifier: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } },
      launches: ['claude/claude-opus-5-5'],
      value: {
        ...qualityOnlyResult([uncertain], acceptF1('High chưa kiểm chứng được: nghiêng về phía sửa.')),
        // Verifier bị từ chối nên bước null được ghi lại: kết quả là partial, không phải thành công (O5).
        status: 'partial',
        failedSteps: [{ step: 'Kiểm chứng batch (giai đoạn Kiểm chứng finding)', reason: 'agent() trả null' }],
      },
      error: true,
    },
  ]) {
    await t.test(name, async () => {
      const fake = fakePaseo({
        models,
        waitForFinish({ title, config }) {
          if (title === 'Review diff') {
            if (limitReviewer && config.provider.startsWith('claude/')) return { status: 'error', error: 'HTTP 429' };
            return { status: 'idle', lastMessage: JSON.stringify({ findings: [finding] }) };
          }
          return { status: 'idle', lastMessage: JSON.stringify({ verdicts: [{ id: 'F1', verdict: 'confirmed', evidence: 'Đã kiểm chứng' }] }) };
        },
      });
      const result = await run(fake, '', { workflow, args: { scope: 'Phạm vi cố định', ...args }, resolveAgent });

      assert.deepEqual(fake.children.map(({ request }) => request.config.provider), launches);
      const expected = value ?? qualityOnlyResult([confirmed], acceptF1('Verifier xác nhận.'));
      if (same) {
        assert.equal(result.value.verification, `Kiểm chứng cùng provider (${same}): provider khác không khả dụng.`);
        assert.deepEqual({ ...result.value, verification: undefined }, { ...expected, verification: undefined });
        assert.match(fake.notifications[0].text, sameProviderNote);
      } else {
        assert.deepEqual(result.value, expected);
      }
      if (name.startsWith('an explicit')) assert.match(fake.notifications[0].text, /provider khác reviewer/i);
    });
  }
});

test('create_worker requires a model for a provider override and rejects a conflicting prefix', async (t) => {
  const { fake, create } = workerToolFixture(t);
  const override = await create({ agent: 'explorer', provider: 'codex' });
  assert.equal(override.isError, true);
  assert.match(override.text, /Cần truyền model cho provider codex/);

  const conflict = await create({ agent: 'explorer', provider: 'codex', model: 'claude/claude-haiku-5-5' });
  assert.equal(conflict.isError, true);
  assert.match(conflict.text, /Provider "codex" mâu thuẫn với tiền tố "claude"/);
  assert.equal(fake.children.length, 0);
  assert.deepEqual(fake.modelRequests, []);
});

import { buildForkContext, forkContextLimit, formatForkContext } from '../server/fork-context.ts';

function forkFixture(t, { provider = 'claude', model = 'claude-sonnet-5-5', thinkingOptionId = 'high', metadata = {} } = {}) {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const caller = fake.register({
    id: 'forker', workspaceId, cwd: tmpdir(), status: 'idle', metadata, provider, model, thinkingOptionId,
  });
  const create = (input) => execute(hooks, fake, caller.agent, 'create_worker', { ...workerInput, ...input });
  return { fake, caller, create };
}

test('fork context keeps the newest entries within the byte limit', async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `dòng ${i} ` + 'ế'.repeat(1000));
  const text = formatForkContext(lines);
  assert.ok(Buffer.byteLength(text) <= forkContextLimit);
  assert.ok(text.includes('dòng 399 '));
  assert.ok(!text.includes('dòng 0 '));
  assert.ok(text.includes('lược phần cũ'));
  assert.ok(text.indexOf('dòng 398 ') < text.indexOf('dòng 399 '));
  assert.ok(!formatForkContext(['một', 'hai']).includes('lược phần cũ'));

  const state = { entries: [], reads: [], agent: { status: 'idle', metadata: {} } };
  for (let i = 0; i < 300; i++) append(state, 'turn-' + i, { type: 'assistant_message', text: `tin ${i} ` + 'x'.repeat(2000) });
  const fake = fakePaseo();
  fake.register({ id: 'long', workspaceId, status: 'idle', metadata: {} });
  const long = fake.agents.get('long');
  long.entries.push(...state.entries);
  const built = await buildForkContext(fake.paseo.agents.ref('long'));
  assert.ok(built.bytes <= forkContextLimit);
  assert.ok(built.text.includes('tin 299 '));
  assert.ok(!built.text.includes('tin 0 '));
  assert.ok(long.reads.length < 20, 'đọc dừng sớm khi đã đủ trần');
});

test('fork rejects agent or workflow and creates nothing', async (t) => {
  const { fake, create } = forkFixture(t);
  for (const extra of [{ agent: 'explorer' }, { workflow: 'utracode:code-review' }]) {
    const result = await create({ fork: true, ...extra });
    assert.equal(result.isError, true);
    assert.ok(result.text.includes('fork'));
  }
  assert.equal(fake.children.length, 0);
});

test('fork inherits the caller selection, passes context as an attachment and sets depth', async (t) => {
  const { fake, caller, create } = forkFixture(t, { metadata: { [workerDepthKey]: 1 } });
  append(caller, 'turn-1', { type: 'user_message', text: 'Hãy sửa lỗi X' });
  append(caller, 'turn-1', { type: 'assistant_message', text: 'Đã xem tệp Y' });
  const result = await create({ fork: true });
  assert.ok(!result.isError, result.text);
  const { request } = fake.children[0];
  assert.equal(request.config.provider, 'claude/claude-sonnet-5-5');
  assert.equal(request.config.thinkingOptionId, 'high');
  assert.equal(request.metadata[workerDepthKey], 2);
  assert.equal(request.prompt, workerInput.task);
  const [attachment] = request.attachments;
  assert.equal(attachment.type, 'text');
  assert.equal(attachment.contextKind, 'fork');
  assert.ok(attachment.text.includes('Hãy sửa lỗi X') && attachment.text.includes('Đã xem tệp Y'));
});

test('fork can switch provider and is blocked at the depth limit', async (t) => {
  const { fake, create } = forkFixture(t);
  const other = await create({ fork: true, provider: 'codex', model: 'gpt-6.2-sol' });
  assert.ok(!other.isError, other.text);
  assert.equal(fake.children[0].request.config.provider, 'codex/gpt-6.2-sol');
  assert.equal(fake.children[0].request.attachments[0].contextKind, 'fork');

  const last = forkFixture(t, { metadata: { [workerDepthKey]: maxWorkerDepth - 1 } });
  assert.ok(!(await last.create({ fork: true })).isError);
  assert.equal(last.fake.children[0].request.metadata[workerDepthKey], maxWorkerDepth);

  // Worker tầng cuối không còn công cụ create_worker nên không fork được.
  const deep = forkFixture(t, { metadata: { [workerDepthKey]: maxWorkerDepth } });
  await assert.rejects(deep.create({ fork: true }), /Tool is unavailable: create_worker/);
  assert.equal(deep.fake.children.length, 0);
});

test('without fork, create_worker sends no attachments', async (t) => {
  const { fake, create } = forkFixture(t);
  const result = await create({ provider: 'codex', model: 'gpt-6.2-sol' });
  assert.ok(!result.isError, result.text);
  assert.equal('attachments' in fake.children[0].request, false);
});

async function resumeFixture(t, fake = fakePaseo()) {
  const cwd = await mkdtemp(join(tmpdir(), 'utracode-resume-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { hooks } = pluginHooks(t);
  const caller = { id: callerId, workspaceId, cwd, metadata: {} };
  const scriptPath = 'resume.workflow.js';
  const start = (input = {}, agent = caller) =>
    execute(hooks, fake, agent, 'run_workflow', { scriptPath, ...input });
  async function completed(response) {
    const id = response.structuredContent?.runId;
    assert.match(id ?? '', uuid, response.text);
    const message = await until(() =>
      fake.notifications.find(({ options }) => options.messageId === id), 'result for ' + id);
    assert.equal((await readRun(id)).status, 'done', message.text);
    return { id, text: message.text, value: (await readResult(id)).value };
  }
  async function writeAgent(id, body, defaults = '') {
    const dir = join(cwd, '.utracode', 'agents', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'AGENT.md'), `---\nname: ${id}\ndescription: Resume fixture\nmode: auto\n${defaults}---\n\n${body}\n`);
  }
  return {
    fake, caller, start, completed, writeAgent,
    writeScript: (body) => writeFile(join(cwd, scriptPath), script(body)),
    readPage: (input) => execute(hooks, fake, caller, 'read_workflow_result', input),
  };
}

test('resume uses the current script and only reruns steps with changed inputs or effective AGENT.md', async (t) => {
  const { fake, writeScript, writeAgent, start, completed } = await resumeFixture(t);
  const stable = `agent("stable", ${workflowSelection})`;
  const profiled = `agent("profiled", { ...${workflowSelection}, agentType: "resume-probe" })`;
  const source = (prompt) => `return [await ${stable}, await agent("${prompt}", ${workflowSelection}), await ${profiled}];`;
  await writeAgent('resume-probe', 'Original definition');
  await writeScript(source('old prompt'));
  const original = await completed(await start());
  assert.deepEqual(original.value, ['stable', 'old prompt', 'profiled']);
  assert.equal(fake.children.length, 3);

  await writeScript(source('new prompt'));
  const edited = await completed(await start({ resumeFromRunId: original.id }));
  assert.notEqual(edited.id, original.id);
  assert.deepEqual(edited.value, ['stable', 'new prompt', 'profiled']);
  assert.deepEqual(fake.children.slice(3).map(({ request }) => request.prompt), ['new prompt']);
  assert.match(edited.text, /2 bước dùng cache/);

  await writeAgent('resume-probe', 'Updated definition');
  const redefined = await completed(await start({ resumeFromRunId: edited.id }));
  assert.deepEqual(redefined.value, edited.value);
  const launched = fake.children.slice(4);
  assert.deepEqual(launched.map(({ request }) => request.prompt), ['profiled']);
  assert.match(launched[0].request.config.systemPrompt, /Updated definition/);
  assert.match(redefined.text, /2 bước dùng cache/);
});

test('chained resume preserves duplicate occurrences and fallback token savings, and reruns null', async (t) => {
  let duplicates = 0;
  let nullAttempts = 0;
  const fake = fakePaseo({
    models: { ...workerModels, claude: [workerModels.claude[0]] },
    waitForFinish({ prompt, config }) {
      const usage = (inputTokens, outputTokens) => ({ final: { lastUsage: { inputTokens, outputTokens } } });
      if (prompt === 'duplicate') {
        ++duplicates;
        return { status: 'idle', lastMessage: 'duplicate ' + duplicates, ...usage(duplicates, 2) };
      }
      if (prompt === 'fallback') {
        if (config.provider.startsWith('claude/')) {
          return { status: 'error', error: 'HTTP 429', ...usage(3, 1) };
        }
        return { status: 'idle', lastMessage: 'fallback result', ...usage(5, 2) };
      }
      ++nullAttempts;
      return { status: 'idle', lastMessage: nullAttempts === 1 ? null : 'recovered', ...usage(4, 1) };
    },
  });
  const { writeAgent, writeScript, start, completed } = await resumeFixture(t, fake);
  await writeAgent('resume-fallback', 'Default model fixture',
    'provider: claude\nmodel: claude-sonnet-5-5\neffort: high\n');
  const body = `
    const first = await agent("duplicate", ${workflowSelection});
    const second = await agent("duplicate", ${workflowSelection});
    const fallback = await agent("fallback", { agentType: "resume-fallback", includeProvider: true });
    const recovered = await agent("retry null", ${workflowSelection});
    return { first, second, fallback, recovered, spent: budget.spent() };
  `;
  await writeScript(body);
  const original = await completed(await start());
  const expected = {
    first: 'duplicate 1', second: 'duplicate 2',
    fallback: { provider: 'codex', model: 'gpt-6.2-sol', value: 'fallback result' }, recovered: null, spent: 23,
  };
  // Lần chạy đầu có bước null nên bị đánh dấu partial kèm tên bước (O5).
  assert.deepEqual(original.value, { ...expected, status: 'partial', failedSteps: [{ step: 'retry null', reason: 'agent() trả null' }] });
  const originalSteps = await readSteps(original.id);
  assert.equal(originalSteps.length, 3);
  assert.notEqual(originalSteps[0].key, originalSteps[1].key);
  assert.deepEqual(originalSteps.map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens]),
    [[1, 2], [2, 2], [8, 3]]);
  assert.deepEqual(fake.children.filter(({ request }) => request.prompt === 'fallback')
    .map(({ request }) => request.config.provider), ['claude/claude-sonnet-5-5', 'codex/gpt-6.2-sol']);
  const originalLaunches = fake.children.length;
  assert.equal(originalLaunches, 5);

  const resumed = await completed(await start({ resumeFromRunId: original.id }));
  assert.deepEqual(resumed.value, { ...expected, recovered: 'recovered', spent: 5 });
  assert.deepEqual(fake.children.slice(originalLaunches).map(({ request }) => request.prompt), ['retry null']);
  assert.match(resumed.text, /3 bước dùng cache, tiết kiệm 18 token/);
  const resumedSteps = await readSteps(resumed.id);
  assert.deepEqual(resumedSteps.slice(0, 3), originalSteps);
  assert.equal(resumedSteps.length, 4);

  await writeScript(body
    .replace('agentType: "resume-fallback", includeProvider: true', 'includeProvider: true, agentType: "resume-fallback"')
    .replace('return { first', `const miss = await agent("budget miss", ${workflowSelection});
    return { miss, first`));
  const chained = await completed(await start({ resumeFromRunId: resumed.id, budget: { maxTokens: 0 } }));
  // Bước 'budget miss' chủ ý bị từ chối (hết ngân sách) nên kết quả là partial kèm tên bước (O5).
  assert.deepEqual(chained.value, {
    ...resumed.value, spent: 0, miss: null,
    status: 'partial', failedSteps: [{ step: 'budget miss', reason: 'agent() trả null' }],
  });
  assert.match(chained.text, /4 bước dùng cache, tiết kiệm 23 token/);
  assert.deepEqual(await readSteps(chained.id), resumedSteps);
  assert.equal(fake.children.length, originalLaunches + 1);
});

test('resume hits cache after 50 uncached agents while rejecting another miss', async (t) => {
  const { fake, writeScript, start, completed } = await resumeFixture(t);
  const cached = `agent("cached", ${workflowSelection})`;
  await writeScript(`return await ${cached};`);
  const original = await completed(await start());
  assert.equal(original.value, 'cached');
  await writeScript(`
    const misses = await parallel(Array.from({ length: 50 }, (_, i) =>
      () => agent("miss " + i, ${workflowSelection})));
    return [misses, await ${cached}, await agent("overflow", ${workflowSelection})];
  `);

  const resumed = await completed(await start({ resumeFromRunId: original.id }));
  assert.deepEqual(resumed.value, [Array.from({ length: 50 }, (_, i) => 'miss ' + i), 'cached', null]);
  assert.match(resumed.text, /1 bước dùng cache/);
  assert.equal(fake.children.length, 51);
});

test('resume denies sibling and cross-workspace callers before abort, then waits for archive before starting as ancestor', async (t) => {
  const finish = Promise.withResolvers();
  let archiving = false;
  const releaseArchive = Promise.withResolvers();
  t.after(() => {
    finish.resolve();
    releaseArchive.resolve();
  });
  const fake = fakePaseo({
    async waitForFinish({ prompt }) {
      if (prompt === 'blocked') {
        await finish.promise;
      }
      return { status: 'idle', lastMessage: prompt };
    },
    async archive({ prompt }) {
      if (prompt !== 'blocked') return;
      archiving = true;
      await releaseArchive.promise;
    },
  });
  const { caller, writeScript, start, completed } = await resumeFixture(t, fake);
  const member = { ...caller, id: 'origin' };
  const sibling = { ...member, id: 'sibling' };
  fake.register({ ...member, labels: { [parentLabel]: 'lead' } });
  fake.register(sibling);
  fake.register({ ...caller, id: 'lead', labels: { [parentLabel]: caller.id } });
  const stable = `agent("finished", ${workflowSelection})`;
  await writeScript(`return [await ${stable}, await agent("blocked", ${workflowSelection})];`);
  const original = await start({}, member);
  const id = original.structuredContent?.runId;
  assert.match(id ?? '', uuid, original.text);
  await until(() => fake.children[1]?.waits, 'old run to block in waitForFinish');

  for (const [agent, error] of [
    [sibling, /người tạo run hoặc tổ tiên/],
    [{ ...member, workspaceId: 'other-workspace' }, /workspace hiện tại/],
  ]) {
    const denied = await start({ resumeFromRunId: id }, agent);
    assert.equal(denied.isError, true);
    assert.match(denied.text, error);
    assert.equal((await readRun(id)).status, 'running');
    assert.equal(archiving, false);
    assert.equal(fake.children[1].archives, 0);
  }

  await writeScript(`return [await ${stable}, await agent("replacement", ${workflowSelection})];`);
  const pending = start({ resumeFromRunId: id });
  await Promise.race([
    until(() => archiving, 'old workflow to begin archiving'),
    pending.then((response) => assert.fail('Resume replied before archive: ' + response.text)),
  ]);
  assert.equal(await Promise.race([pending, delay(50, 'still waiting')]), 'still waiting');
  assert.equal(fake.children.length, 2);
  assert.equal((await readRun(id)).status, 'running');

  releaseArchive.resolve();
  const resumed = await completed(await pending);
  assert.notEqual(resumed.id, id);
  assert.deepEqual(resumed.value, ['finished', 'replacement']);
  assert.equal(fake.children[1].archives, 1);
  const oldMeta = await readRun(id);
  assert.equal(oldMeta.status, 'aborted');
  assert.equal(oldMeta.error, `Bị huỷ để resume bởi run ${resumed.id}.`);
  assert.ok(oldMeta.endedAt <= (await readRun(resumed.id)).startedAt);
  // Người tạo run cũ (origin) được báo; không phải tin kết quả của chính run cũ.
  const superseded = fake.notifications.filter(({ id: to }) => to === 'origin');
  assert.equal(superseded.length, 1);
  assert.match(superseded[0].text, new RegExp(`Run ${id} bị huỷ để resume bởi run ${resumed.id}`));
  assert.equal(fake.notifications.some(({ options }) => options.messageId === id), false);
  assert.deepEqual(fake.children.map(({ request }) => request.prompt), ['finished', 'blocked', 'replacement']);
});

test('hook recognises the real HEAD (b5fd7a3) prompts of all 11 bundled agents', async (t) => {
  await hostLibrary(t);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const create = (systemPrompt) => hooks.get('agent.create.before')(
    { request: { config: { systemPrompt }, metadata: {} } }, { paseo: fake.paseo },
  );
  // Fixture lấy bằng `git show b5fd7a3:shared/agent-profiles.generated.ts` (agentProfiles[*].systemPrompt).
  const head = JSON.parse(await readFile(new URL('./fixtures/head-agent-prompts.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(head).length, 11);
  assert.deepEqual(Object.keys(head).sort(), Object.keys(agentProfiles).sort());
  // Chặn việc fixture âm thầm trùng bản hiện tại: ít nhất verifier và workflow-maker đã đổi thân prompt.
  assert.notEqual(head.verifier, agentProfiles.verifier.systemPrompt);
  assert.notEqual(head['workflow-maker'], agentProfiles['workflow-maker'].systemPrompt);
  for (const [id, base] of Object.entries(head)) {
    if (id === workflowMaker.id) {
      const result = await create(base);
      assert.equal(result?.metadata['utracode.workflowMaker'], true, id);
      assert.equal(await create(`${base}\n\nKhác.`), undefined, id);
      continue;
    }
    const result = await create(workerSystemPrompt({ id, systemPrompt: base }));
    assert.equal(result?.metadata[workerDepthKey], 1, id);
    assert.equal(await create(`${base}\n\nKhác.`), undefined, id);
  }
});

test('Main resumes a tier-1 Worker run using the real snapshot shape (parent in labels), non-ancestors are denied', async (t) => {
  const fake = fakePaseo();
  const { caller, writeScript, start, completed } = await resumeFixture(t, fake);
  const worker = { ...caller, id: 'worker1', parentAgentId: caller.id, metadata: { [workerDepthKey]: 1 } };
  const stranger = { ...caller, id: 'stranger' };
  fake.register({ ...worker, labels: { [parentLabel]: caller.id } });
  fake.register({ ...stranger, labels: {} });
  assert.equal('parentAgentId' in fake.agents.get('worker1').agent, true, 'tool-context field is unrelated to the snapshot under test');
  delete fake.agents.get('worker1').agent.parentAgentId;
  await writeScript(`return await agent("one", ${workflowSelection});`);
  const original = await completed(await start({}, worker));

  const denied = await start({ resumeFromRunId: original.id }, stranger);
  assert.equal(denied.isError, true);
  assert.match(denied.text, /người tạo run hoặc tổ tiên/);

  const resumed = await completed(await start({ resumeFromRunId: original.id }));
  assert.notEqual(resumed.id, original.id);
  assert.equal(resumed.value, 'one');
});

test('run_workflow returns an error to the caller when the run record cannot be created', async (t) => {
  const { writeScript, start } = await resumeFixture(t);
  await writeScript('return 1;');
  const root = runsRoot();
  await rm(root, { recursive: true, force: true });
  await writeFile(root, 'not a directory');
  t.after(async () => {
    await rm(root, { force: true });
    await mkdir(root, { recursive: true });
  });
  const response = await start();
  assert.equal(response.isError, true, response.text);
  assert.equal(response.structuredContent, undefined);
});

test('workflow result preview and one-unit pages preserve surrogate pairs', async (t) => {
  const { writeScript, start, completed, readPage } = await resumeFixture(t);
  const offset = 3_999; // Opening JSON quote plus 3,998 ASCII characters.
  const value = 'x'.repeat(offset - 1) + '🧪!';
  await writeScript('return args;');
  const result = await completed(await start({ args: value }));
  assert.equal(result.value, value);
  const json = JSON.stringify(value);
  const preview = result.text.split('\nKết quả ')[1].split('\nTệp kết quả')[0];
  assert.equal(preview, json.slice(0, offset) + '… (đã cắt bớt)');
  for (const requestedOffset of [offset, offset + 1]) {
    const page = await readPage({ runId: result.id, offset: requestedOffset, limit: 1 });
    assert.equal(page.text, '🧪');
    assert.deepEqual(page.structuredContent, {
      runId: result.id, offset, nextOffset: offset + 2, totalLength: json.length, chunk: '🧪',
    });
  }
});

test('hook still recognises workflow-maker prompts in the legacy (parse-time) and launch-time forms', async (t) => {
  await hostLibrary(t);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const create = (systemPrompt) => hooks.get('agent.create.before')(
    { request: { config: { systemPrompt }, metadata: {} } }, { paseo: fake.paseo },
  );
  // Dạng cũ: câu nhắc `tools` đã nằm sẵn trong prompt lúc parse (profile plugin cài trước đây).
  const legacy = `${workflowMaker.systemPrompt}\n\n## Giới hạn công cụ\n\n- Chỉ dùng công cụ tương ứng với: Read, Grep, Glob, Write.`;
  for (const prompt of [legacy, launched(workflowMaker, 'claude'), launched(workflowMaker, 'codex')]) {
    const result = await create(prompt);
    assert.ok(result && Object.values(result.metadata).includes(true), prompt);
  }
  assert.equal(await create(`${workflowMaker.systemPrompt}\n\nKhác.`), undefined);
});

test('read_agent_reference lists, reads and refuses escapes; create_worker prompt lists file names but not contents', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'utracode-reference-tool-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, '.utracode', 'agents', 'ref-agent');
  await mkdir(join(agentDir, 'references', 'sub'), { recursive: true });
  await writeFile(join(agentDir, 'AGENT.md'), '---\nname: ref-agent\ndescription: Có references\nmode: auto\n---\n\nPrompt gốc.\n');
  await writeFile(join(agentDir, 'references', 'checklist.md'), 'NỘI DUNG BÍ MẬT CHECKLIST');
  await writeFile(join(agentDir, 'references', 'sub', 'deep.md'), 'sâu');
  await writeFile(join(cwd, 'outside.txt'), 'ngoài');

  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const main = { id: 'main', workspaceId, cwd, metadata: {} };
  const call = (name, input, agent = main) => execute(hooks, fake, agent, name, input);

  const listed = await call('read_agent_reference', { agent: 'ref-agent' });
  assert.ok(!listed.isError, listed.text);
  assert.match(listed.text, /^- checklist\.md$/m);
  assert.match(listed.text, /^- sub\/deep\.md$/m);
  assert.equal((await call('read_agent_reference', { agent: 'ref-agent', path: 'sub/deep.md' })).text, 'sâu');
  // Worker tầng 2 cũng có tool.
  assert.equal((await call('read_agent_reference', { agent: 'ref-agent', path: 'checklist.md' }, { ...main, metadata: { [workerDepthKey]: 2 } })).text, 'NỘI DUNG BÍ MẬT CHECKLIST');
  // Bản đi kèm của workflow-maker đọc được từ repo không có references.
  const bundled = await call('read_agent_reference', { agent: 'workflow-maker', path: 'workflow-template.md' }, { ...main, cwd: tmpdir() });
  assert.ok(!bundled.isError && bundled.text.includes('Kết luận và bàn giao'), bundled.text);

  for (const path of ['../AGENT.md', '../../outside.txt', '/etc/passwd']) {
    const result = await call('read_agent_reference', { agent: 'ref-agent', path });
    assert.equal(result.isError, true, path);
    assert.match(result.text, /không hợp lệ/);
  }
  const missing = await call('read_agent_reference', { agent: 'ref-agent', path: 'nope.md' });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /checklist\.md/);
  assert.equal((await call('read_agent_reference', { agent: 'verifier' })).isError, true);

  const created = await call('create_worker', { ...workerInput, agent: 'ref-agent', provider: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
  assert.ok(!created.isError, created.text);
  const { systemPrompt } = fake.children.at(-1).request.config;
  assert.ok(systemPrompt.includes('read_agent_reference'));
  assert.match(systemPrompt, /^- checklist\.md$/m);
  assert.match(systemPrompt, /^- sub\/deep\.md$/m);
  assert.ok(!systemPrompt.includes('NỘI DUNG BÍ MẬT CHECKLIST'));
  // Agent không có references giữ nguyên prompt cũ.
  await call('create_worker', { ...workerInput, agent: 'verifier' });
  assert.ok(!fake.children.at(-1).request.config.systemPrompt.includes('read_agent_reference'));
});

test('a script returning needs_decision notifies Main to ask, and resume with args.decisions reuses cached steps', async (t) => {
  const { fake, writeScript, start, completed } = await resumeFixture(t);
  await writeScript(`
    const analysis = await agent("phân tích", ${workflowSelection});
    if (!args?.decisions) {
      return { status: "needs_decision", questions: [{ id: "q1", question: "Dùng A hay B?", options: ["A", "B"] }] };
    }
    return { status: "done", analysis, applied: await agent("áp dụng " + args.decisions.q1, ${workflowSelection}) };
  `);
  const first = await completed(await start());
  assert.equal(first.value.status, 'needs_decision');
  assert.equal(first.value.questions[0].question, 'Dùng A hay B?');
  assert.match(first.text, /CẦN QUYẾT ĐỊNH/);
  assert.ok(first.text.includes(`resumeFromRunId "${first.id}"`) && first.text.includes('args.decisions'));
  assert.equal(fake.children.length, 1);

  const resumed = await completed(await start({ resumeFromRunId: first.id, args: { decisions: { q1: 'B' } } }));
  assert.deepEqual(resumed.value, { status: 'done', analysis: 'phân tích', applied: 'áp dụng B' });
  assert.doesNotMatch(resumed.text, /CẦN QUYẾT ĐỊNH/);
  assert.match(resumed.text, /1 bước dùng cache/);
  assert.deepEqual(fake.children.slice(1).map(({ request }) => request.prompt), ['áp dụng B']);
});

test('a Worker that ends with [CẦN QUYẾT ĐỊNH] is surfaced to Main as needing a decision, not as done', async (t) => {
  assert.match(workerSystemPrompt(agentProfiles.explorer), /\[CẦN QUYẾT ĐỊNH\]/);
  assert.doesNotMatch(workerHandoff, /CẦN QUYẾT ĐỊNH/);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = fake.register({ id: 'main', workspaceId, cwd: tmpdir(), status: 'idle', metadata: {} });
  const created = await execute(hooks, fake, main.agent, 'create_worker', {
    title: 'Worker', task: 'Làm việc.', agent: 'explorer', ...codexSelection,
  });
  assert.ok(!created.isError, created.text);
  const child = fake.agents.get(fake.children[0].id);
  append(child, 'turn-1', { type: 'assistant_message', text: '[CẦN QUYẾT ĐỊNH]\n1. Dùng A hay B? — lựa chọn: A) x B) y' });
  setTurn(child, null);
  const message = await until(() => messagesTo(fake, 'main', /CẦN QUYẾT ĐỊNH/)[0], 'decision notice to Main');
  assert.match(message.text, /đã hoàn thành lượt này nhưng CẦN QUYẾT ĐỊNH/);
  assert.match(message.text, /send_agent_prompt/);
  assert.match(message.text, /Dùng A hay B\?/);

  // Báo cáo chỉ trích dẫn khối giữa dòng không phải yêu cầu quyết định.
  await create(main.agent);
  append(fake.agents.get(fake.children[1].id), 'turn-1', { type: 'assistant_message', text: 'Review: Worker dùng khối [CẦN QUYẾT ĐỊNH] đúng chỗ.' });
  setTurn(fake.agents.get(fake.children[1].id), null);
  const done = await until(() => messagesTo(fake, 'main', /Review: Worker dùng/)[0], 'plain completion');
  assert.doesNotMatch(done.text, /đã hoàn thành lượt này nhưng CẦN QUYẾT ĐỊNH/);

  async function create(agent) {
    return execute(hooks, fake, agent, 'create_worker', { title: 'W2', task: 'x', agent: 'explorer', ...codexSelection });
  }
});

test('implementer references are bundled and readable by any writer agent via read_agent_reference', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const call = (name, input) => execute(hooks, fake, main, name, input);

  const listed = await call('read_agent_reference', { agent: 'implementer' });
  assert.ok(!listed.isError, listed.text);
  assert.match(listed.text, /^- writer-rules\.md$/m);
  const rules = await call('read_agent_reference', { agent: 'implementer', path: 'writer-rules.md' });
  assert.ok(!rules.isError, rules.text);
  for (const needle of ['git add -A', 'RED → GREEN', 'MUTATE → RED → RESTORE → GREEN', 'Chỉ push khi brief của Main cấp rõ', 'Oracle độc lập']) {
    assert.ok(rules.text.includes(needle), needle);
  }
  // Các writer khác trỏ về implementer thay vì lặp lại chi tiết.
  for (const id of ['implementer', 'bug-fixer', 'refactorer', 'test-writer', 'doc-writer']) {
    const prompt = agentProfiles[id].systemPrompt;
    assert.match(prompt, /Chỉ push khi brief của Main cấp rõ/, id);
    assert.ok(prompt.split('\n').length < 150, id);
    if (id !== 'implementer') assert.match(prompt, /agent: implementer/, id);
  }
  // create_worker liệt kê tên tệp nhưng không nhúng nội dung.
  const created = await call('create_worker', { ...workerInput, agent: 'implementer', provider: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
  assert.ok(!created.isError, created.text);
  const { systemPrompt } = fake.children.at(-1).request.config;
  assert.match(systemPrompt, /writer-rules\.md/);
  assert.doesNotMatch(systemPrompt, /Commit gate/);
});

test('Main instructions carry the brief fields, push authority and acceptance checklist', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const result = await hooks.get('agent.open.before')(
    { request: { workspaceId, purpose: 'interactive', tools: [], metadata: {} } }, { paseo: fake.paseo },
  );
  const text = result.appendSystemPrompt.join('\n');
  for (const needle of ['Premise', 'Owned scope', 'Excluded', 'Authority', 'Concurrency', 'Verification', 'Handoff contract',
    'chỉ cho push', 'git cat-file -e', 'git show --stat', 'hai writer', 'tự hỏi người dùng', 'clarify-task', 'brainstorm cũng vậy']) {
    assert.ok(text.includes(needle), needle);
  }
  // N1: việc nhỏ, báo cáo 5 mục, chất vấn đề bài nêu sẵn giải pháp.
  assert.doesNotMatch(text, /kể cả khi yêu cầu rất ngắn/);
  assert.match(text, /Việc nhỏ \([^)]*\) thì tự làm hoặc giao đúng một Worker không kèm workflow, không gọi \S*\s+hay clarify-task/);
  for (const needle of ['Việc nhỏ', 'phản hồi liên tục', 'writer', '5 mục', 'brief đã giao', 'ràng buộc từ người dùng', 'mặc định Main tự chọn', 'Defer', 'Unknown', 'nêu sẵn cách làm']) {
    assert.ok(text.includes(needle), needle);
  }
});

test('Worker prompt records labelled defaults and may challenge the Premise; clarify-task and template carry N1 fields', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const created = await execute(hooks, fake, main, 'create_worker', { title: 'W', task: 'x', agent: 'implementer', ...codexSelection });
  assert.ok(!created.isError, created.text);
  const launchedPrompt = fake.children.at(-1).request.config.systemPrompt;
  assert.match(launchedPrompt, /mặc định Worker tự chọn ghi kèm nhãn/);
  assert.match(launchedPrompt, /chất vấn lựa chọn đang dùng/);
  assert.match(launchedPrompt, /Ràng buộc có nguồn thì không chất vấn/);
  const clarify = await execute(hooks, fake, main, 'read_workflow', { id: 'clarify-task' });
  for (const needle of ['Open assumptions', 'Questionable choices', '6 ô']) assert.ok(clarify.text.includes(needle), needle);
  const template = await execute(hooks, fake, main, 'read_agent_reference', { agent: 'workflow-maker', path: 'workflow-template.md' });
  for (const needle of ['discovery', 'verification']) assert.ok(template.text.includes(needle), needle);
});

test('X1: writer-rules has Outcome probe and out-of-scope/rebuttal rules; clarify-task Proof is an observable outcome', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const rules = await execute(hooks, fake, main, 'read_agent_reference', { agent: 'implementer', path: 'writer-rules.md' });
  for (const needle of ['Outcome probe', 'vá triệu chứng', 'ngoài phạm vi sở hữu: không sửa', 'phản bác bằng evidence', 'Không âm thầm bỏ qua']) assert.ok(rules.text.includes(needle), needle);
  const clarify = await execute(hooks, fake, main, 'read_workflow', { id: 'clarify-task' });
  for (const needle of ['Outcome quan sát được nào', '"Test pass" một mình không phải Proof', 'CI xanh', '6 ô']) assert.ok(clarify.text.includes(needle), needle);
});

const fixSha = 'c'.repeat(40);
const fixLoop = { ok: true, command: 'node repro.mjs', output: 'FAIL: expected 3 got 2', deterministic: true, reproRate: '', methodsTried: ['test'], reason: '' };
const fixBaseline = {
  ok: true, minimalCommand: 'node min.mjs', minimalOutput: 'FAIL', originalOutput: 'FAIL: expected 3 got 2', symptomMatched: true,
  sensitive: false, sensitiveReason: '', baseSha: 'a'.repeat(40), branch: 'feat/x', dirtyPaths: ['plans/'], reason: '',
};
const fixHypotheses = { hypotheses: ['H1', 'H2', 'H3'].map((id) => ({ id, claim: `claim ${id}`, prediction: `nếu ${id} thì ...`, probe: `probe ${id}` })) };
const fixAttempt = (patch = {}) => ({
  status: 'fixed', rootCause: 'off-by-one', summary: 'sửa', changedFiles: ['src/a.ts', 'test/a.test.mjs'],
  regression: { added: true, test: 'test/a.test.mjs', seamNote: '', redOutput: 'RED', greenOutput: 'GREEN' },
  mutation: { done: false, mutate: '', redOutput: '', restored: false, greenOutput: '' },
  loopOutputAfter: 'ok', debugGrep: '', commit: { sha: fixSha, base: 'a'.repeat(40), branch: 'feat/x', message: 'fix: x' },
  failure: '', question: '', ...patch,
});
const fixVerify = { verdict: 'pass', checks: [{ name: 'loop', command: 'node repro.mjs', output: 'ok', passed: true }], headSha: fixSha, shaReadable: true, debugTagsFound: false, notes: '' };
function fixBugFake(overrides = {}) {
  const responses = { loop: fixLoop, baseline: fixBaseline, hypotheses: fixHypotheses, verify: fixVerify, attempt: () => fixAttempt(), ...overrides };
  return fakePaseo({
    waitForFinish({ title }) {
      let response;
      if (title === 'Dựng vòng phản hồi') response = responses.loop;
      else if (title === 'Thu nhỏ repro và baseline') response = responses.baseline;
      else if (title === 'Lập giả thuyết') response = responses.hypotheses;
      else if (title.startsWith('Kiểm giả thuyết')) response = { id: title.slice(-2), verdict: title.endsWith('H1') ? 'confirmed' : 'refuted', evidence: 'out', suggestedSeam: 'src/a.ts' };
      else if (title.startsWith('Sửa lần')) response = responses.attempt(Number(title.slice(-1)));
      else if (title === 'Verify chéo') response = responses.verify;
      return { status: 'idle', lastMessage: JSON.stringify(response) };
    },
  });
}
const fixArgs = { symptom: 'Tổng đơn hàng sai khi có 3 mục' };

test('fix-bug stops with needs_decision before any hypothesis when no red command can be built', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:fix-bug' });
  for (const [name, loop] of [
    ['not ok', { ...fixLoop, ok: false, command: '', reason: 'Cần log production', methodsTried: ['test', 'curl'] }],
    ['flaky without rate', { ...fixLoop, deterministic: false, reproRate: '' }],
  ]) {
    const fake = fixBugFake({ loop });
    const result = await run(fake, '', { workflow, args: fixArgs });
    assert.equal(result.value.status, 'needs_decision', name);
    assert.equal(result.value.questions[0].id, 'loop-env', name);
    assert.deepEqual(fake.children.map(({ request }) => request.title), ['Dựng vòng phản hồi'], name);
  }
  const bad = await run(fixBugFake(), '', { workflow, args: {} });
  assert.match(bad.error, /args\.symptom/);
  const same = await run(fixBugFake(), '', { workflow, args: { ...fixArgs, fixer: codexSelection, verifier: codexSelection } });
  assert.match(same.error, /provider khác bên sửa/);
});

test('fix-bug runs all five steps, one writer, cross-provider verify of the committed SHA, 6-box handoff', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:fix-bug' });
  const fake = fixBugFake();
  const listReferences = async (id) => id === 'bug-fixer' ? ['diagnosis-loop.md', 'hitl-loop.template.sh'] : [];
  const result = await run(fake, '', { workflow, args: { ...fixArgs, scope: 'src/' }, listReferences });
  assert.deepEqual(fake.children.map(({ request }) => request.title), [
    'Dựng vòng phản hồi', 'Thu nhỏ repro và baseline', 'Lập giả thuyết',
    'Kiểm giả thuyết H1', 'Kiểm giả thuyết H2', 'Kiểm giả thuyết H3', 'Sửa lần 1', 'Verify chéo',
  ]);
  const value = result.value;
  assert.equal(value.status, 'done');
  assert.equal(value.outcome, 'complete');
  assert.deepEqual(value.candidate, { sha: fixSha, base: 'a'.repeat(40), branch: 'feat/x' });
  assert.equal(value.verification.proofLevel, 'L2');
  assert.equal(value.ownership.state, 'released');
  for (const key of ['scope', 'unknownRisk', 'hypotheses']) assert.ok(key in value, key);
  assert.equal(value.hypotheses.filter(({ verdict }) => verdict === 'confirmed').length, 1);

  const requests = fake.children.map(({ request }) => request);
  const fixerRequest = requests.find(({ title }) => title === 'Sửa lần 1');
  const verifyRequest = requests.find(({ title }) => title === 'Verify chéo');
  // Bước agent() của workflow nhận danh sách tệp references như create_worker (chỉ tên, không nhúng nội dung).
  assert.match(fixerRequest.config.systemPrompt, /## Tài liệu tham khảo của agent[\s\S]*- hitl-loop\.template\.sh/);
  assert.doesNotMatch(fixerRequest.config.systemPrompt, /Xong Phase 1/);
  assert.doesNotMatch(probesSystemPrompt(requests), /Tài liệu tham khảo của agent/);
  assert.match(fixerRequest.prompt, /KHÔNG push/);
  assert.match(fixerRequest.prompt, /src\//);
  assert.match(fixerRequest.prompt, /plans\//);
  assert.ok(requests.filter(({ title }) => title.startsWith('Sửa lần')).length === 1);
  // Bên sửa là Claude (mặc định bug-fixer), verifier phải sang Codex và đọc đúng SHA, chạy lại lệnh gốc.
  assert.match(fixerRequest.config.provider, /^claude\//);
  assert.match(verifyRequest.config.provider, /^codex\//);
  assert.ok(verifyRequest.prompt.includes(fixSha));
  assert.ok(verifyRequest.prompt.includes(fixLoop.command));
  assert.match(verifyRequest.prompt, /DEBUG-/);
  // Bước kiểm giả thuyết dùng agent chỉ đọc.
  const probes = requests.filter(({ title }) => title.startsWith('Kiểm giả thuyết'));
  assert.equal(probes.length, 3);
  for (const { prompt } of probes) assert.match(prompt, /Chỉ đọc repo/);
  assert.ok(fake.maxActive() <= 4);
});

function probesSystemPrompt(requests) {
  return requests.find(({ title }) => title.startsWith('Kiểm giả thuyết')).config.systemPrompt;
}

test('fix-bug requires mutation proof for sensitive code and retries when it is missing', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:fix-bug' });
  const mutation = { done: true, mutate: 'đổi >= thành >', redOutput: 'RED', restored: true, greenOutput: 'GREEN' };
  const fake = fixBugFake({
    baseline: { ...fixBaseline, sensitive: true, sensitiveReason: 'auth' },
    attempt: (number) => number === 1 ? fixAttempt() : fixAttempt({ mutation }),
  });
  const result = await run(fake, '', { workflow, args: fixArgs });
  assert.equal(result.value.status, 'done');
  assert.equal(result.value.verification.proofLevel, 'L3');
  assert.deepEqual(fake.children.map(({ request }) => request.title).filter((title) => title.startsWith('Sửa lần')), ['Sửa lần 1', 'Sửa lần 2']);
  assert.match(result.value.unknownRisk.join('\n'), /1 lần sửa trước thất bại/);
  assert.match(fake.children.find(({ request }) => request.title === 'Sửa lần 2').request.prompt, /MUTATE→RED→RESTORE→GREEN/);
});

test('fix-bug asks for a decision after three failed fixes and resume with args.decisions reuses diagnosis steps', async (t) => {
  const fake = fixBugFake({ attempt: () => fixAttempt({ status: 'failed', failure: 'vẫn đỏ', commit: { sha: '', base: '', branch: '', message: '' } }) });
  const { start, completed } = await resumeFixture(t, fake);
  const first = await completed(await start({ scriptPath: undefined, name: 'utracode:fix-bug', args: fixArgs }));
  assert.equal(first.value.status, 'needs_decision');
  assert.equal(first.value.questions[0].id, 'fix-architecture');
  assert.equal(first.value.context.attempts.length, 3);
  // Qua run_workflow thật, thư viện agent cấp danh sách references đi kèm.
  assert.match(fake.children[0].request.config.systemPrompt, /- hypotheses-instrument\.md/);
  assert.match(first.text, /CẦN QUYẾT ĐỊNH/);
  const titles = () => fake.children.map(({ request }) => request.title);
  assert.equal(titles().filter((title) => title.startsWith('Sửa lần')).length, 3);
  assert.ok(!titles().includes('Verify chéo'));

  // Lần sau sửa được: các bước chẩn đoán dùng cache, chỉ bước sửa và verify chạy lại.
  const second = fixBugFake();
  const resumed = await runFixResume(t, second, first.id);
  assert.equal(resumed.value.status, 'done');
  assert.match(resumed.text, /6 bước dùng cache/);
  assert.deepEqual(second.children.map(({ request }) => request.title), ['Sửa lần 1', 'Verify chéo']);
  assert.ok(second.children[0].request.prompt.includes('fix-architecture: Thử hướng khác'));
});

async function runFixResume(t, fake, resumeFromRunId) {
  const { start, completed } = await resumeFixture(t, fake);
  return completed(await start({
    scriptPath: undefined, name: 'utracode:fix-bug', resumeFromRunId,
    args: { ...fixArgs, decisions: { 'fix-architecture': 'Thử hướng khác' } },
  }));
}

test('fix-bug verifier switches provider when the fixer is pinned to codex', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:fix-bug' });
  const fake = fixBugFake();
  await run(fake, '', { workflow, args: { ...fixArgs, fixer: codexSelection } });
  const verify = fake.children.map(({ request }) => request).find(({ title }) => title === 'Verify chéo');
  assert.match(verify.config.provider, /^claude\//);
});

test('workflow agent() steps list the agent references, and the bug-fixer references are bundled', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const listed = await execute(hooks, fake, main, 'read_agent_reference', { agent: 'bug-fixer' });
  for (const file of ['diagnosis-loop.md', 'hypotheses-instrument.md', 'hitl-loop.template.sh']) {
    assert.match(listed.text, new RegExp(`^- ${file.replace('.', '\\.')}$`, 'm'), file);
  }
  const loop = await execute(hooks, fake, main, 'read_agent_reference', { agent: 'bug-fixer', path: 'diagnosis-loop.md' });
  for (const needle of ['Xong Phase 1', 'seam đúng', '[DEBUG-', 'writer-rules.md', 'Sửa lần ba']) assert.ok(loop.text.includes(needle), needle);
  const hitl = await execute(hooks, fake, main, 'read_agent_reference', { agent: 'bug-fixer', path: 'hitl-loop.template.sh' });
  assert.match(hitl.text, /KHÔNG phải workflow script/);
});

test('P5 plan-delivery workflows load, their references are bundled, and team instructions say three review rounds', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const call = (name, input) => execute(hooks, fake, main, name, input);

  const listed = await call('read_workflow', {});
  const bodies = {};
  for (const id of ['plan-changes', 'clarify-task', 'commit-changes', 'prepare-pull-request', 'ship-pr']) {
    assert.match(listed.text, new RegExp(`^- ${id} — `, 'm'), id);
    const read = await call('read_workflow', { id });
    assert.ok(!read.isError, read.text);
    assert.ok(read.text.split('\n').length < 150, id);
    bodies[id] = read.text;
  }
  for (const [id, needles] of Object.entries({
    'plan-changes': ['EXPANSION', 'HOLD', 'REDUCTION', 'expand', 'contract', 'writer lease', '≥3 item', '[CẦN QUYẾT ĐỊNH]', 'trigger replan', 'CI'],
    'clarify-task': ['Main tự chạy', '6 ô', 'tối đa 5 câu', 'đáp án đề xuất', 'grep'],
    'commit-changes': ['writer-rules.md', 'Quét secret', 'rc', 'base..head', 'chưa có quyền'],
    'prepare-pull-request': ['origin/<base>...origin/<head>', 'Quét secret', 'Summary', 'Evidence', 'Merge Danger', 'trạng thái push'],
    'ship-pr': ['Preflight', 'Đỏ thì dừng', 'review-verify', 'sửa', 'bỏ qua', 'báo nhầm', 'chạy lại test', 'prepare-pull-request'],
  })) {
    for (const needle of needles) assert.ok(bodies[id].toLowerCase().includes(needle.toLowerCase()), `${id}: ${needle}`);
  }

  // Sửa theo review: quét nội dung đã stage + dải commit, review chưa xong không coi là sạch, nháp chưa push dùng SHA local.
  assert.match(bodies['commit-changes'], /git diff --cached \| grep/);
  assert.match(bodies['commit-changes'], /Quét dải commit/);
  assert.match(bodies['ship-pr'], /no_review/);
  assert.match(bodies['ship-pr'], /quét dải/i);
  assert.match(bodies['prepare-pull-request'], /SHA local/);
  assert.doesNotMatch(bodies['commit-changes'], /git diff -- <path> \| grep/);

  // Frontmatter hợp lệ với sync-agents: agent của từng workflow có thật.
  const frontmatter = (text) => text.match(/^agent: (\S+)/m)?.[1];
  for (const id of Object.keys(bodies)) assert.ok(agentProfiles[frontmatter(bodies[id])], id);

  for (const [agent, files] of Object.entries({
    planner: ['scope-challenge.md', 'plan-template.md', 'replan-triggers.md'],
    'pr-writer': ['pr-template.md'],
  })) {
    const refs = await call('read_agent_reference', { agent });
    for (const file of files) {
      assert.match(refs.text, new RegExp(`^- ${file.replace('.', '\\.')}$`, 'm'), file);
      assert.ok(agentReferences[agent][file].length > 200, file);
      assert.ok(!(await call('read_agent_reference', { agent, path: file })).isError, file);
    }
  }
  const template = await call('read_agent_reference', { agent: 'planner', path: 'plan-template.md' });
  for (const needle of ['Test seam', 'Bỏ bước này có hại gì', 'hạn dùng', 'gợi ý', 'Vấn đề', 'User stories', 'Quyết định triển khai', 'Quyết định test', 'Ngoài phạm vi']) assert.ok(template.text.includes(needle), needle);

  const spec = await call('read_agent_reference', { agent: 'code-reviewer', path: 'spec-compliance.md' });
  for (const needle of ['contract', 'giữ contract/outcome']) assert.ok(spec.text.includes(needle), needle);
  assert.ok(bodies['plan-changes'].includes('phạm vi + contract'));

  for (const id of ['planner', 'pr-writer']) assert.ok(agentProfiles[id].systemPrompt.split('\n').length < 150, id);
  const { teamInstructions } = await import('../shared/profiles.ts');
  assert.match(teamInstructions, /tối đa ba vòng review → sửa/);
  assert.doesNotMatch(teamInstructions, /hai vòng/);
});

// ---- P6: security-audit, predict-change, plan-redteam, implement-verify ----
const respondByTitle = (handler) => fakePaseo({
  waitForFinish(request) {
    const response = handler(request.title, request);
    return { status: 'idle', lastMessage: JSON.stringify(response) };
  },
});
const titlesOf = (fake) => fake.children.map(({ request }) => request.title);
const requestOf = (fake, title) => fake.children.map(({ request }) => request).find((request) => request.title === title);
const head40 = 'd'.repeat(40);

const auditScope = { ok: true, mode: 'repo', head: head40, base: '', stack: ['node'], manifests: ['package.json'], auditCommands: ['npm audit --json'], files: 12, fileList: ['src/a.ts'], description: 'toàn repo', reason: '' };
const auditFinding = (patch = {}) => ({ id: 'F1', severity: 'High', class: 'injection', category: 'A03', location: 'src/a.ts:10', issue: 'SQL nối chuỗi', evidence: 'query("..." + id)', fix: 'tham số hoá', ...patch });
const emptyGroup = { coverage: 'ok', commands: ['grep'], findings: [] };
const awsKey = 'AKIAIOSFODNN7EXAMPLE';
function auditFake(overrides = {}) {
  const r = {
    scope: auditScope,
    'Quét STRIDE': { ...emptyGroup, findings: [auditFinding(), auditFinding({ id: 'F2', severity: 'Low', class: 'logging', location: 'src/log.ts:3', issue: 'log thiếu' })] },
    'Quét OWASP': { ...emptyGroup, findings: [auditFinding({ id: 'O1', severity: 'Critical', issue: 'SQL injection khai thác được' })] },
    'Quét dependency': { coverage: 'npm', auditRan: true, command: 'npm audit --json', outputExcerpt: '0 vulnerabilities', unavailableReason: '', findings: [] },
    'Quét secret': { ...emptyGroup, findings: [{ id: 'S1', severity: 'Critical', kind: 'aws-access-key', location: 'src/cfg.ts:2', first4: 'AKIA', last2: 'LE', length: 20, stillValid: 'unknown', evidence: `khoá nằm trong chuỗi ${awsKey}`, fix: 'xoay khoá' }] },
    verdicts: (request) => ({ verdicts: [...request.prompt.matchAll(/"id":"([^"]+)"/g)].map(([, id]) => ({ id, verdict: 'confirmed', evidence: 'tái hiện' })) }),
    ...overrides,
  };
  return respondByTitle((title, request) => {
    if (title === 'Kiểm tra phạm vi') return r.scope;
    if (title.startsWith('Kiểm chứng batch')) return typeof r.verdicts === 'function' ? r.verdicts(request) : r.verdicts;
    return r[title];
  });
}

test('security-audit scans four read-only groups in parallel, dedupes by location and class, and masks secrets', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' });
  const fake = auditFake();
  const result = await run(fake, '', { workflow, args: { scope: 'src/' } });
  const value = result.value;
  assert.deepEqual(titlesOf(fake).slice(0, 5).sort(), ['Kiểm tra phạm vi', 'Quét OWASP', 'Quét STRIDE', 'Quét dependency', 'Quét secret'].sort());
  assert.equal(value.status, 'done');
  for (const key of ['outcome', 'candidate', 'scope', 'verification', 'unknownRisk', 'ownership']) assert.ok(key in value, key);
  assert.equal(value.candidate.head, head40);
  // STRIDE F1 (High) và OWASP O1 (Critical) cùng vị trí và class → một finding Critical, ghi cả hai nguồn.
  const injection = value.verification.findings.filter(({ class: kind }) => kind === 'injection');
  assert.equal(injection.length, 1);
  assert.equal(injection[0].severity, 'Critical');
  assert.deepEqual(injection[0].sources.sort(), ['owasp', 'stride']);
  assert.deepEqual(value.verification.summary, { Critical: 2, High: 0, Medium: 0, Low: 1 });
  // Secret: chỉ 4 ký tự đầu + 2 cuối, không giá trị đầy đủ ở bất kỳ đâu (kể cả finding của nhóm khác và prompt của verifier).
  const secret = value.verification.findings.find(({ class: kind }) => kind === 'secret');
  assert.match(secret.issue, /AKIA…LE/);
  assert.ok(!JSON.stringify(value).includes(awsKey));
  assert.ok(fake.children.every(({ request }) => !(request.title.startsWith('Kiểm chứng') && request.prompt.includes(awsKey))));
  // Chỉ quét: mỗi nhóm nhận lệnh chỉ đọc; Low không qua verifier; Accept có gợi ý fix-bug.
  for (const title of ['Quét STRIDE', 'Quét OWASP', 'Quét dependency', 'Quét secret']) assert.match(requestOf(fake, title).prompt, /Chỉ đọc: không sửa tệp/, title);
  assert.ok(!requestOf(fake, 'Kiểm chứng batch 1').prompt.includes('log thiếu'));
  assert.equal(injection[0].suggestedFix.workflow, 'fix-bug');
  assert.match(injection[0].suggestedFix.args.symptom, /src\/a\.ts/);
  assert.ok(value.verification.findings.find(({ severity }) => severity === 'Low').suggestedFix === null);
  assert.match(value.ownership.reason, /không sửa tệp/);
  assert.ok(fake.maxActive() <= 4);
});

test('security-audit scrubs a full secret even when a scanner leaks it into free text', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' });
  const leaked = `token=\"${awsKey}\" và ghp_${'a1B2'.repeat(9)}`;
  const fake = auditFake({ 'Quét STRIDE': { ...emptyGroup, findings: [auditFinding({ id: 'L1', class: 'config', location: 'src/x.ts:1', evidence: leaked })] } });
  const result = await run(fake, '', { workflow, args: {} });
  const text = JSON.stringify(result.value);
  assert.ok(!text.includes(awsKey));
  assert.ok(!text.includes('a1B2a1B2a1B2'));
  assert.match(text, /AKIA…LE/);
  assert.match(text, /ghp_…B2/);
  assert.ok(!fake.children.some(({ request }) => request.prompt.includes(awsKey)));
});

test('security-audit verifier runs on another provider and adjudicates Medium+; unverified Medium is deferred', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' });
  const fake = auditFake({
    'Quét STRIDE': { ...emptyGroup, findings: [auditFinding({ id: 'M1', severity: 'Medium', class: 'dos', location: 'src/m.ts:1' }), auditFinding({ id: 'R1', severity: 'High', class: 'authz', location: 'src/r.ts:1' })] },
    'Quét OWASP': emptyGroup, 'Quét secret': emptyGroup,
    verdicts: () => ({ verdicts: [{ id: 'ST-1', verdict: 'refuted', evidence: 'đã có kiểm soát' }] }),
  });
  const result = await run(fake, '', { workflow, args: { base: 'main' } });
  assert.match(requestOf(fake, 'Quét STRIDE').config.provider, /^claude\//);
  assert.match(requestOf(fake, 'Kiểm chứng batch 1').config.provider, /^codex\//);
  const decisions = Object.fromEntries(result.value.verification.adjudication.map(({ id, decision }) => [id, decision]));
  assert.deepEqual(Object.values(decisions).sort(), ['Defer', 'Reject']);
  assert.equal(result.value.verification.rejected.length, 1);
  assert.match(requestOf(fake, 'Kiểm tra phạm vi').prompt, /main/);
});

test('security-audit stops without scanning on an empty scope, and rejects same-provider scanner and verifier', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' });
  const empty = auditFake({ scope: { ...auditScope, ok: false, files: 0, reason: 'diff rỗng' } });
  const stopped = await run(empty, '', { workflow, args: { base: 'main' } });
  assert.deepEqual(stopped.value, { status: 'no_audit', reason: 'diff rỗng' });
  assert.deepEqual(titlesOf(empty), ['Kiểm tra phạm vi']);
  const same = await run(auditFake(), '', { workflow, args: { scanner: codexSelection, verifier: codexSelection } });
  assert.match(same.error, /provider khác bên quét/);
  const badBase = await run(auditFake(), '', { workflow, args: { base: 'a..b' } });
  assert.match(badBase.error, /args\.base/);
});

const predictCheck = { ok: true, evaluable: true, title: 'Chuyển JWT sang session', proposalText: 'Thay JWT bằng cookie phiên', sourcePath: '', affectedFiles: ['src/auth'], missing: [], reason: '' };
const persona = (id, patch = {}) => ({ persona: id, evaluable: true, missing: '', stance: 'support', blocker: false, blockerReason: '', summary: `MARK-${id}`, assumptions: [], risks: [], ...patch });
function predictFake(overrides = {}) {
  const r = {
    check: predictCheck,
    personas: {},
    synthesis: { agreements: ['cùng ý'], conflicts: [] },
    debate: (id) => ({ conflictId: 'C1', persona: id, action: 'compromise', position: 'thoả hiệp', newEvidence: 'src/auth:1', stillBlocker: false }),
    verdict: { verdict: 'GO', reason: 'ổn', topRisks: [], recommendations: ['làm'], resolutions: [] },
    ...overrides,
  };
  const ids = { 'Persona Kiến trúc': 'architecture', 'Persona Security': 'security', 'Persona Hiệu năng': 'performance', 'Persona UX/DX': 'ux-dx', 'Persona Vận hành/độ tin cậy': 'operations' };
  return respondByTitle((title, request) => {
    if (title === 'Kiểm tra đề xuất') return r.check;
    if (ids[title]) return r.personas[ids[title]] ?? persona(ids[title]);
    if (title === 'Gom đồng thuận và xung đột') return r.synthesis;
    if (title.startsWith('Debate ')) return r.debate(request.prompt.match(/persona="([^"]+)"/)[1]);
    if (title === 'Chốt verdict') return r.verdict;
  });
}
const conflict = { id: 'C1', topic: 'lưu phiên', personas: ['security', 'performance'], positions: [{ persona: 'security', position: 'cần Redis' }, { persona: 'performance', position: 'chậm' }] };

test('predict-change runs five independent personas in batches of 4 + 1 that never see each other', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:predict-change' });
  const fake = predictFake();
  const result = await run(fake, '', { workflow, args: { proposal: 'Chuyển JWT sang session' } });
  assert.deepEqual(titlesOf(fake).slice(0, 2), ['Kiểm tra đề xuất', 'Persona Kiến trúc']);
  const personaTitles = titlesOf(fake).filter((title) => title.startsWith('Persona '));
  assert.equal(personaTitles.length, 5);
  assert.equal(personaTitles[4], 'Persona Vận hành/độ tin cậy');
  // Persona thứ năm chỉ bắt đầu sau khi cả bốn persona đầu đã xong (batch 4 + 1).
  assert.equal(fake.children.find(({ request }) => request.title === personaTitles[4]).waits >= 1, true);
  for (const title of personaTitles) {
    const { prompt } = requestOf(fake, title);
    assert.ok(!/MARK-/.test(prompt), `${title} thấy kết quả persona khác`);
  }
  assert.ok(requestOf(fake, 'Chốt verdict').prompt.includes('MARK-security'));
  assert.equal(result.value.status, 'done');
  assert.equal(result.value.verification.verdict, 'GO');
  assert.equal(result.value.verification.debates.length, 0);
  assert.ok(!titlesOf(fake).some((title) => title.startsWith('Debate')));
  for (const key of ['outcome', 'candidate', 'scope', 'verification', 'unknownRisk', 'ownership']) assert.ok(key in result.value, key);
  assert.ok(fake.maxActive() <= 4);
});

test('predict-change debates only the personas in a conflict, once, and records the resolution', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:predict-change' });
  const fake = predictFake({
    personas: { security: persona('security', { stance: 'concerns', blocker: true, blockerReason: 'phiên lộ' }), performance: persona('performance') },
    synthesis: { agreements: [], conflicts: [conflict] },
    verdict: { verdict: 'CAUTION', reason: 'cần Redis', topRisks: [{ risk: 'lộ phiên', severity: 'High', mitigation: 'Redis' }], recommendations: [], resolutions: [{ conflictId: 'C1', resolution: 'dùng Redis', resolved: true }] },
  });
  const result = await run(fake, '', { workflow, args: { proposal: 'x' } });
  const debateTitles = titlesOf(fake).filter((title) => title.startsWith('Debate'));
  assert.deepEqual(debateTitles.sort(), ['Debate C1 Hiệu năng', 'Debate C1 Security']);
  const securityDebate = requestOf(fake, 'Debate C1 Security').prompt;
  assert.match(securityDebate, /cần Redis/);
  assert.match(securityDebate, /performance: chậm/);
  assert.equal(result.value.verification.debates.length, 2);
  assert.equal(result.value.verification.conflicts[0].resolution.resolved, true);
  assert.equal(result.value.verification.verdict, 'CAUTION');
});

test('predict-change never reports a lighter verdict than an unresolved blocker or High risk', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:predict-change' });
  const blocked = predictFake({ personas: { security: persona('security', { stance: 'oppose', blocker: true, blockerReason: 'auth bypass' }) } });
  assert.equal((await run(blocked, '', { workflow, args: { proposal: 'x' } })).value.verification.verdict, 'STOP');
  const risky = predictFake({ personas: { performance: persona('performance', { stance: 'concerns', risks: [{ id: 'R', severity: 'High', risk: 'N+1', evidence: 'a.ts:1', mitigation: 'batch' }] }) } });
  assert.equal((await run(risky, '', { workflow, args: { proposal: 'x' } })).value.verification.verdict, 'CAUTION');
  // Blocker đã debate nhưng vẫn blocker → STOP dù agent chốt CAUTION.
  const stuck = predictFake({
    personas: { security: persona('security', { blocker: true, blockerReason: 'lộ' }) },
    synthesis: { agreements: [], conflicts: [conflict] },
    debate: (id) => ({ conflictId: 'C1', persona: id, action: 'maintain', position: 'giữ', newEvidence: '', stillBlocker: id === 'security' }),
    verdict: { verdict: 'CAUTION', reason: 'tạm', topRisks: [], recommendations: [], resolutions: [{ conflictId: 'C1', resolution: 'chưa', resolved: false }] },
  });
  const final = await run(stuck, '', { workflow, args: { proposal: 'x' } });
  assert.equal(final.value.verification.verdict, 'STOP');
  assert.match(final.value.verification.reason, /Blocker chưa giải quyết/);
});

test('predict-change returns needs_decision for a vague proposal before spending persona budget', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:predict-change' });
  const vague = predictFake({ check: { ...predictCheck, evaluable: false, missing: ['Thay đổi áp dụng cho dịch vụ nào?'], reason: 'mơ hồ' } });
  const result = await run(vague, '', { workflow, args: { proposal: 'làm cho tốt hơn' } });
  assert.equal(result.value.status, 'needs_decision');
  assert.equal(result.value.questions[0].id, 'predict-clarify-1');
  assert.deepEqual(titlesOf(vague), ['Kiểm tra đề xuất']);
  // Ba persona không đánh giá được cũng dừng ở needs_decision.
  const personas3 = predictFake({ personas: Object.fromEntries(['architecture', 'security', 'performance'].map((id) => [id, persona(id, { evaluable: false, missing: `thiếu ${id}` })])) });
  const stopped = await run(personas3, '', { workflow, args: { proposal: 'x' } });
  assert.equal(stopped.value.status, 'needs_decision');
  assert.ok(stopped.value.questions.some(({ question }) => question === 'thiếu security'));
  assert.ok(!titlesOf(personas3).includes('Chốt verdict'));
  const bad = await run(predictFake(), '', { workflow, args: {} });
  assert.match(bad.error, /args\.proposal/);
});

const redCheck = (patch = {}) => ({ ok: true, planPath: 'plans/p/plan.md', files: ['plans/p/plan.md', 'plans/p/phase-01.md'], phaseCount: 4, totalLines: 300, title: 'Plan P', reason: '', ...patch });
const redFinding = (id, severity = 'High', patch = {}) => ({ id, title: `lỗi ${id}`, severity, location: `Phase 1 ${id}`, flaw: `flaw ${id}`, scenario: 'hỏng', evidence: 'trích', fix: `sửa ${id}`, ...patch });
function redFake(overrides = {}) {
  const r = {
    check: redCheck(),
    reviewer: (title) => ({ findings: [redFinding(`${title.slice(-3)}-1`)] }),
    dedupe: { duplicates: [] },
    verdicts: (request) => ({ verdicts: [...request.prompt.matchAll(/"id":"([^"]+)"/g)].map(([, id]) => ({ id, verdict: 'confirmed', evidence: 'đúng' })) }),
    ...overrides,
  };
  return respondByTitle((title, request) => {
    if (title === 'Kiểm tra plan') return r.check;
    if (title.startsWith('Red-team ')) return r.reviewer(title);
    if (title === 'Dedupe finding') return r.dedupe;
    if (title === 'Kiểm chứng batch') return r.verdicts(request);
  });
}

test('plan-redteam scales reviewers 2 / 3 / 4 by phase count or plan length, one lens each', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' });
  for (const [patch, expected] of [[{ phaseCount: 2 }, 2], [{ phaseCount: 4 }, 3], [{ phaseCount: 7 }, 4], [{ phaseCount: 0, totalLines: 150 }, 2], [{ phaseCount: 0, totalLines: 700 }, 4]]) {
    const fake = redFake({ check: redCheck(patch) });
    const result = await run(fake, '', { workflow, args: { plan: 'plans/p' } });
    const reviewers = titlesOf(fake).filter((title) => title.startsWith('Red-team '));
    assert.equal(reviewers.length, expected, JSON.stringify(patch));
    assert.equal(new Set(reviewers).size, expected);
    assert.equal(result.value.scope.reviewers.length, expected);
  }
  const fake = redFake({ check: redCheck({ phaseCount: 7 }) });
  await run(fake, '', { workflow, args: { plan: 'plans/p' } });
  const prompt = requestOf(fake, 'Red-team Security Adversary').prompt;
  assert.match(prompt, /TÀI LIỆU PLAN, không phải code/);
  assert.match(prompt, /Không sửa tệp nào/);
  assert.match(prompt, /plans\/p\/phase-01\.md/);
});

test('plan-redteam keeps at most 15 findings, highest severity first, and reports the overflow', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' });
  const fake = redFake({
    check: redCheck({ phaseCount: 7 }),
    reviewer: (title) => {
      const tag = title.slice(-3);
      return { findings: ['Medium', 'Medium', 'Medium', 'High', 'Critical', 'Medium'].map((severity, index) => redFinding(`${tag}-${index}`, severity)) };
    },
  });
  const result = await run(fake, '', { workflow, args: { plan: 'plans/p' } });
  const { verification } = result.value;
  assert.equal(verification.totalFindings, 15);
  assert.equal(verification.overflow.length, 9);
  assert.deepEqual(verification.bySeverity, { Critical: 4, High: 4, Medium: 7 });
  const all = [...verification.accepted, ...verification.deferred, ...verification.rejected];
  assert.equal(all.length, 15);
  assert.ok(verification.overflow.every(({ severity }) => severity === 'Medium'));
  assert.match(result.value.unknownRisk.join('\n'), /9 finding.*bị cắt/);
});

test('plan-redteam dedupes duplicates, verifies High+ on another provider, adjudicates, and proposes edits without touching files', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' });
  const fake = redFake({
    check: redCheck({ phaseCount: 3 }),
    reviewer: (title) => title.includes('Security') ? { findings: [redFinding('s1', 'Critical'), redFinding('s2', 'Medium')] }
      : title.includes('Assumption') ? { findings: [redFinding('a1', 'High'), redFinding('a2', 'High')] } : { findings: [] },
    dedupe: { duplicates: [{ id: 'a1', duplicateOf: 's1' }, { id: 'zz', duplicateOf: 's1' }, { id: 's2', duplicateOf: 's2' }] },
    verdicts: () => ({ verdicts: [{ id: 's1', verdict: 'confirmed', evidence: 'plan thiếu auth' }, { id: 'a2', verdict: 'refuted', evidence: 'plan đã xử lý ở phase 2' }] }),
  });
  const result = await run(fake, '', { workflow, args: { plan: 'plans/p' } });
  const { verification } = result.value;
  assert.match(requestOf(fake, 'Red-team Security Adversary').config.provider, /^claude\//);
  assert.match(requestOf(fake, 'Kiểm chứng batch').config.provider, /^codex\//);
  // Chỉ finding Critical/High (sau dedupe) vào verifier; Medium thì không.
  const verifyPrompt = requestOf(fake, 'Kiểm chứng batch').prompt;
  assert.ok(verifyPrompt.includes('"id":"s1"') && verifyPrompt.includes('"id":"a2"') && !verifyPrompt.includes('"id":"s2"'));
  assert.deepEqual(Object.fromEntries(verification.adjudication.map(({ id, decision }) => [id, decision])), { s1: 'Accept', a2: 'Reject', s2: 'Defer' });
  assert.deepEqual(verification.accepted.map(({ id }) => id), ['s1']);
  assert.equal(verification.accepted[0].alsoFoundBy.length, 1);
  assert.deepEqual(verification.proposedEdits.map(({ id }) => id), ['s1']);
  assert.match(result.value.ownership.reason, /không sửa file plan/);
});

test('plan-redteam stops when the plan is unreadable, rejects same-provider verifier and keeps results when a reviewer fails', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' });
  const missing = redFake({ check: redCheck({ ok: false, files: [], reason: 'không có plan' }) });
  assert.deepEqual((await run(missing, '', { workflow, args: { plan: 'x' } })).value, { status: 'no_review', reason: 'không có plan' });
  assert.deepEqual(titlesOf(missing), ['Kiểm tra plan']);
  assert.match((await run(redFake(), '', { workflow, args: { plan: 'x', reviewer: codexSelection, verifier: codexSelection } })).error, /provider khác reviewer/);
  assert.match((await run(redFake(), '', { workflow, args: {} })).error, /args\.plan/);
  const partial = redFake({ check: redCheck({ phaseCount: 3 }), reviewer: (title) => title.includes('Failure') ? 'không phải schema' : { findings: [redFinding(title.slice(-3))] } });
  const result = await run(partial, '', { workflow, args: { plan: 'x' } });
  assert.equal(result.value.outcome, 'partial');
  assert.match(result.value.unknownRisk.join('\n'), /failure/);
});

const implCheck = { ok: true, base: '', branch: 'feat/x', head: 'a'.repeat(40), dirtyPaths: ['plans/'], testCommand: 'npm test', typecheckCommand: 'npm run typecheck', reason: '' };
const implCommit = (n) => ({ sha: String(n).repeat(40), base: 'a'.repeat(40), branch: 'feat/x', message: 'feat: x' });
const implAttempt = (n, patch = {}) => ({
  status: 'done', summary: `vòng ${n}`, changedFiles: ['src/a.ts'], sensitive: false, proofLevel: 'L2', redOutput: 'RED', greenOutput: 'GREEN',
  mutation: { done: false, mutate: '', redOutput: '', restored: false, greenOutput: '' }, commit: implCommit(n), failure: '', question: '', ...patch,
});
const implGreen = (n) => ({ headSha: String(n).repeat(40), checks: [{ name: 'test', command: 'npm test', ran: true, exitCode: 0, output: 'pass 10' }, { name: 'typecheck', command: 'npm run typecheck', ran: true, exitCode: 0, output: '' }], notes: '' });
const implRed = (n) => ({ headSha: String(n).repeat(40), checks: [{ name: 'test', command: 'npm test', ran: true, exitCode: 1, output: 'FAIL expected 3 got 2' }], notes: '' });
const implClean = (n) => ({ headSha: String(n).repeat(40), findings: [], acceptanceMet: true, acceptanceNotes: '', sensitive: false, sensitiveReason: '' });
function implFake(overrides = {}) {
  const r = { check: implCheck, impl: (n) => implAttempt(n), test: (n) => implGreen(n), review: (n) => implClean(n), ...overrides };
  return respondByTitle((title) => {
    if (title === 'Kiểm tra đầu vào') return r.check;
    const n = Number(title.slice(-1));
    if (title.startsWith('Triển khai vòng')) return r.impl(n);
    if (title.startsWith('Test vòng')) return r.test(n);
    if (title.startsWith('Review vòng')) return r.review(n);
  });
}
const implArgs = { task: 'Thêm giảm giá', acceptance: ['3 mục giảm 10%', 'không âm'] };

test('implement-verify finishes in one round: one writer, test+typecheck on the pinned commit, review of the commit range, other-provider checks', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' });
  const fake = implFake();
  const result = await run(fake, '', { workflow, args: implArgs });
  assert.deepEqual(titlesOf(fake), ['Kiểm tra đầu vào', 'Triển khai vòng 1', 'Test vòng 1', 'Review vòng 1']);
  const value = result.value;
  assert.equal(value.status, 'done');
  assert.deepEqual(value.candidate, { sha: '1'.repeat(40), base: 'a'.repeat(40), branch: 'feat/x' });
  assert.equal(value.scope.range, `${'a'.repeat(40)}..${'1'.repeat(40)}`);
  for (const key of ['outcome', 'scope', 'verification', 'unknownRisk', 'ownership']) assert.ok(key in value, key);
  const impl = requestOf(fake, 'Triển khai vòng 1');
  assert.match(impl.config.provider, /^claude\//);
  assert.match(impl.prompt, /KHÔNG push/);
  assert.match(impl.prompt, /3 mục giảm 10%/);
  assert.match(impl.prompt, /plans\//);
  assert.match(requestOf(fake, 'Test vòng 1').config.provider, /^codex\//);
  assert.match(requestOf(fake, 'Review vòng 1').config.provider, /^codex\//);
  assert.ok(requestOf(fake, 'Review vòng 1').prompt.includes(`${'a'.repeat(40)}..${'1'.repeat(40)}`));
  assert.match(requestOf(fake, 'Review vòng 1').prompt, /không đọc working tree/);
  assert.equal(value.verification.checks.length, 2);
});

test('implement-verify feeds red tests and Critical/High findings into the next round and only stops when both are clear', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' });
  const blocker = { id: 'B1', severity: 'High', location: 'src/a.ts:5', issue: 'giảm giá âm', evidence: 'total=-1' };
  const fake = implFake({
    test: (n) => n === 1 ? implRed(1) : implGreen(n),
    review: (n) => n === 2 ? { ...implClean(2), findings: [blocker, { ...blocker, id: 'L1', severity: 'Low' }] } : implClean(n),
  });
  const result = await run(fake, '', { workflow, args: implArgs });
  assert.deepEqual(titlesOf(fake), ['Kiểm tra đầu vào', 'Triển khai vòng 1', 'Test vòng 1', 'Triển khai vòng 2', 'Test vòng 2', 'Review vòng 2', 'Triển khai vòng 3', 'Test vòng 3', 'Review vòng 3']);
  assert.match(requestOf(fake, 'Triển khai vòng 2').prompt, /FAIL expected 3 got 2/);
  assert.match(requestOf(fake, 'Triển khai vòng 3').prompt, /\[High\] B1 src\/a\.ts:5/);
  assert.equal(result.value.status, 'done');
  assert.equal(result.value.candidate.sha, '3'.repeat(40));
  assert.match(result.value.unknownRisk.join('\n'), /2 vòng trước/);
});

test('implement-verify asks for a decision after three rounds and resume with args.decisions reruns with the answer', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' });
  const fake = implFake({ test: (n) => implRed(n) });
  const result = await run(fake, '', { workflow, args: implArgs });
  assert.equal(result.value.status, 'needs_decision');
  assert.equal(result.value.questions[0].id, 'impl-rounds');
  assert.equal(result.value.context.rounds.length, 3);
  assert.equal(titlesOf(fake).filter((title) => title.startsWith('Triển khai vòng')).length, 3);
  assert.ok(!titlesOf(fake).some((title) => title.startsWith('Review')));
  const resumed = implFake();
  const again = await run(resumed, '', { workflow, args: { ...implArgs, decisions: { 'impl-rounds': 'Làm theo hướng B' } } });
  assert.equal(again.value.status, 'done');
  assert.match(requestOf(resumed, 'Triển khai vòng 1').prompt, /impl-rounds: Làm theo hướng B/);
});

test('implement-verify never accepts a wrong SHA, a missing review, missing RED/GREEN or missing mutation proof', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' });
  const wrongSha = implFake({ test: (n) => ({ ...implGreen(n), headSha: 'f'.repeat(40) }) });
  assert.equal((await run(wrongSha, '', { workflow, args: implArgs })).value.status, 'needs_decision');
  const noTest = implFake({ test: (n) => ({ ...implGreen(n), checks: [implGreen(n).checks[1]] }) });
  assert.equal((await run(noTest, '', { workflow, args: implArgs })).value.status, 'needs_decision');
  const noRed = implFake({ impl: (n) => implAttempt(n, { redOutput: '' }) });
  const redResult = await run(noRed, '', { workflow, args: implArgs });
  assert.equal(redResult.value.status, 'needs_decision');
  assert.ok(!titlesOf(noRed).some((title) => title.startsWith('Test')));
  const sensitive = implFake({ impl: (n) => implAttempt(n, n === 1 ? { sensitive: true } : { sensitive: true, proofLevel: 'L3', mutation: { done: true, mutate: 'đổi >=', redOutput: 'RED', restored: true, greenOutput: 'GREEN' } }) });
  const l3 = await run(sensitive, '', { workflow, args: implArgs });
  assert.equal(l3.value.status, 'done');
  assert.equal(l3.value.candidate.sha, '2'.repeat(40));
  const unmet = implFake({ review: (n) => n === 1 ? { ...implClean(1), acceptanceMet: false, acceptanceNotes: 'thiếu "không âm"' } : implClean(n) });
  assert.equal((await run(unmet, '', { workflow, args: implArgs })).value.candidate.sha, '2'.repeat(40));
});

test('implement-verify stops on a blocked writer and validates args and provider selection', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' });
  const blocked = implFake({ impl: () => implAttempt(1, { status: 'blocked', question: 'Đổi schema đơn hàng?' }) });
  const result = await run(blocked, '', { workflow, args: implArgs });
  assert.equal(result.value.questions[0].id, 'impl-boundary');
  assert.deepEqual(titlesOf(blocked), ['Kiểm tra đầu vào', 'Triển khai vòng 1']);
  assert.match((await run(implFake(), '', { workflow, args: { task: 'x' } })).error, /args\.acceptance/);
  assert.match((await run(implFake(), '', { workflow, args: { acceptance: 'x' } })).error, /args\.task/);
  assert.match((await run(implFake(), '', { workflow, args: { ...implArgs, implementer: codexSelection, reviewer: codexSelection } })).error, /provider khác implementer cho reviewer/);
  assert.match((await run(implFake(), '', { workflow, args: { ...implArgs, implementer: codexSelection, tester: codexSelection } })).error, /provider khác implementer cho tester/);
  const badBase = implFake({ check: { ...implCheck, ok: false, reason: 'base không resolve' } });
  assert.equal((await run(badBase, '', { workflow, args: { ...implArgs, base: 'nope' } })).value.questions[0].id, 'impl-env');
});

test('P6 scripts, references and AGENT.md pointers are bundled', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const call = (name, input) => execute(hooks, fake, main, name, input);
  for (const [agent, file, needles] of [
    ['code-reviewer', 'security-checklist.md', ['IDOR', 'A10', 'AKIA[0-9A-Z]{16}', '4 ký tự đầu và 2 ký tự cuối', 'npm audit --json']],
    ['planner', 'predict-personas.md', ['Vận hành/độ tin cậy', 'GO', 'STOP', 'blocker']],
    ['planner', 'redteam-personas.md', ['Security Adversary', 'Failure Mode Analyst', '15 finding', 'Defer']],
  ]) {
    const read = await call('read_agent_reference', { agent, path: file });
    assert.ok(!read.isError, read.text);
    for (const needle of needles) assert.ok(read.text.includes(needle), `${file}: ${needle}`);
  }
  assert.match(agentProfiles['code-reviewer'].systemPrompt, /security-checklist\.md/);
  assert.match(agentProfiles.planner.systemPrompt, /predict-personas\.md/);
  for (const name of ['security-audit', 'predict-change', 'plan-redteam', 'implement-verify']) {
    const workflow = await loadWorkflow(tmpdir(), { name: `utracode:${name}` });
    assert.ok(workflow, name);
  }
});

test('P6 verifiers switch provider when the producer is pinned to codex (excludedProvider is what enforces it)', async () => {
  const audit = auditFake();
  await run(audit, '', { workflow: await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' }), args: { scanner: codexSelection } });
  assert.match(requestOf(audit, 'Quét STRIDE').config.provider, /^codex\//);
  assert.match(requestOf(audit, 'Kiểm chứng batch 1').config.provider, /^claude\//);

  const red = redFake({ check: redCheck({ phaseCount: 3 }) });
  await run(red, '', { workflow: await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' }), args: { plan: 'x', reviewer: codexSelection } });
  assert.match(requestOf(red, 'Red-team Security Adversary').config.provider, /^codex\//);
  assert.match(requestOf(red, 'Kiểm chứng batch').config.provider, /^claude\//);

  const impl = implFake();
  await run(impl, '', { workflow: await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' }), args: { ...implArgs, implementer: codexSelection } });
  assert.match(requestOf(impl, 'Triển khai vòng 1').config.provider, /^codex\//);
  assert.match(requestOf(impl, 'Test vòng 1').config.provider, /^claude\//);
  assert.match(requestOf(impl, 'Review vòng 1').config.provider, /^claude\//);
});

test('security-audit hides a short secret entirely instead of showing 6 of its characters', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' });
  const fake = auditFake({ 'Quét secret': { ...emptyGroup, findings: [{ id: 'S1', severity: 'High', kind: 'password', location: 'src/p.ts:1', first4: 'hunt', last2: 'r2', length: 8, stillValid: 'unknown', evidence: 'mật khẩu ngắn', fix: 'xoay' }] } });
  const result = await run(fake, '', { workflow, args: {} });
  const text = JSON.stringify(result.value);
  assert.match(text, /<REDACTED>/);
  assert.ok(!text.includes('hunt…r2'));
});

test('review fixes: security-audit keeps every dependency CVE of one manifest and scrubs unquoted .env secrets in every field', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:security-audit' });
  const dep = (id, severity, pkg) => auditFinding({ id, severity, class: 'dependency', category: 'A06', location: 'package-lock.json', issue: `${pkg} CVE`, evidence: pkg });
  const fake = auditFake({
    'Quét dependency': { coverage: 'API_KEY=sk_test_abcdef1234567890abcdef12', auditRan: true, command: 'npm audit', outputExcerpt: '', unavailableReason: '', findings: [dep('D1', 'High', 'lodash'), dep('D2', 'Medium', 'minimist'), dep('D3', 'Critical', 'axios')] },
    'Quét STRIDE': { ...emptyGroup, commands: ['cat .env: DB_PASSWORD=Sup3rSecret99xyz'], findings: [] },
    'Quét OWASP': emptyGroup,
  });
  const result = await run(fake, '', { workflow, args: {} });
  const deps = result.value.verification.findings.filter(({ class: kind }) => kind === 'dependency');
  assert.equal(deps.length, 3);
  const text = JSON.stringify(result.value);
  for (const leaked of ['sk_test_abcdef1234567890abcdef12', 'Sup3rSecret99xyz']) assert.ok(!text.includes(leaked), leaked);
});

test('review fixes: plan-redteam dedupe never lowers the severity of the kept finding', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' });
  const fake = redFake({
    check: redCheck({ phaseCount: 3 }),
    reviewer: (title) => title.includes('Security') ? { findings: [redFinding('m1', 'Medium')] } : title.includes('Assumption') ? { findings: [redFinding('c1', 'Critical')] } : { findings: [] },
    dedupe: { duplicates: [{ id: 'c1', duplicateOf: 'm1' }] },
  });
  const result = await run(fake, '', { workflow, args: { plan: 'x' } });
  assert.deepEqual(result.value.verification.accepted.map(({ id, severity }) => [id, severity]), [['m1', 'Critical']]);
  assert.deepEqual(result.value.verification.proposedEdits.map(({ id }) => id), ['m1']);
});

test('review fixes: implement-verify enforces typecheck, L2 floor and reviewer-detected sensitivity, and the reviewer sees decisions', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:implement-verify' });
  const noTypecheck = implFake({ test: (n) => n === 1 ? { ...implGreen(1), checks: [implGreen(1).checks[0], { ...implGreen(1).checks[1], ran: false }] } : implGreen(n) });
  const first = await run(noTypecheck, '', { workflow, args: implArgs });
  assert.equal(first.value.candidate.sha, '2'.repeat(40));
  assert.match(requestOf(noTypecheck, 'Triển khai vòng 2').prompt, /Repo có typecheck/);
  const l1 = implFake({ impl: (n) => implAttempt(n, n === 1 ? { proofLevel: 'L1' } : {}) });
  assert.equal((await run(l1, '', { workflow, args: implArgs })).value.candidate.sha, '2'.repeat(40));
  assert.ok(!titlesOf(l1).includes('Test vòng 1'));
  const mutation = { done: true, mutate: 'x', redOutput: 'RED', restored: true, greenOutput: 'GREEN' };
  const sensitive = implFake({
    impl: (n) => implAttempt(n, n === 1 ? {} : { sensitive: true, proofLevel: 'L3', mutation }),
    review: (n) => n === 1 ? { ...implClean(1), sensitive: true, sensitiveReason: 'tiền' } : implClean(n),
  });
  const s = await run(sensitive, '', { workflow, args: implArgs });
  assert.equal(s.value.candidate.sha, '2'.repeat(40));
  assert.match(requestOf(sensitive, 'Triển khai vòng 2').prompt, /bắt buộc L3/);
  const withDecision = implFake();
  await run(withDecision, '', { workflow, args: { ...implArgs, decisions: { 'impl-rounds': 'nới tiêu chí 2' } } });
  assert.match(requestOf(withDecision, 'Review vòng 1').prompt, /impl-rounds: nới tiêu chí 2/);
});

test('review fixes: predict-change normalises debate keys and always asks something when personas are not evaluable', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:predict-change' });
  const fake = predictFake({
    personas: { security: persona('security', { blocker: true, blockerReason: 'x' }) },
    synthesis: { agreements: [], conflicts: [conflict] },
    debate: () => ({ conflictId: 'sai', persona: 'Security', action: 'maintain', position: 'giữ', newEvidence: '', stillBlocker: false }),
    verdict: { verdict: 'CAUTION', reason: 'r', topRisks: [], recommendations: [], resolutions: [{ conflictId: 'C1', resolution: 'ok', resolved: true }] },
  });
  const result = await run(fake, '', { workflow, args: { proposal: 'x' } });
  assert.deepEqual(result.value.verification.debates.map(({ persona: p, conflictId }) => `${p}/${conflictId}`).sort(), ['performance/C1', 'security/C1']);
  assert.equal(result.value.verification.verdict, 'CAUTION');
  const silent = predictFake({ personas: Object.fromEntries(['architecture', 'security', 'performance'].map((id) => [id, persona(id, { evaluable: false, missing: '' })])) });
  const stopped = await run(silent, '', { workflow, args: { proposal: 'x' } });
  assert.ok(stopped.value.questions.length >= 1);
});

// ---- P6b: provider tạm tắt (D9) ----
const codexOff = () => ['codex'];
const opusModel = 'claude-opus-5-5';
const sonnetModel = 'claude-sonnet-5-5';

// Bật/tắt qua tệp cấu hình của host (cùng nơi Settings ghi), rồi dọn để các test khác không bị ảnh hưởng.
async function withDisabled(t, providers) {
  const library = createLibrary();
  await library.settings.saveDisabledProviders(providers);
  t.after(() => library.settings.saveDisabledProviders([]));
  return library;
}

test('P6b: a default provider that is disabled switches to the other provider for create_worker, with a notice; enabling restores it', async (t) => {
  const library = await withDisabled(t, ['codex']);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const switched = await execute(hooks, fake, main, 'create_worker', { title: 'V', task: 'Kiểm.', agent: 'verifier' });
  assert.ok(!switched.isError, switched.text);
  assert.match(fake.children[0].request.config.provider, /^claude\//);
  assert.match(switched.text, /Đã dùng claude\/\S+ thay cho codex\/sol vì provider codex đang tạm tắt/);

  await library.settings.saveDisabledProviders([]);
  const restored = await execute(hooks, fake, main, 'create_worker', { title: 'V2', task: 'Kiểm.', agent: 'verifier' });
  assert.ok(!restored.isError, restored.text);
  assert.equal(fake.children[1].request.config.provider, 'codex/gpt-6.2-sol');
  assert.doesNotMatch(restored.text, /tạm tắt/);
});

test('P6b: an explicit disabled provider or model is an error that lists the valid choices (create_worker and create_workflow_maker)', async (t) => {
  await withDisabled(t, ['codex']);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  for (const [name, input] of [
    ['create_worker', { title: 'W', task: 'x', agent: 'verifier', ...codexSelection }],
    ['create_worker', { title: 'W', task: 'x', agent: 'verifier', model: 'codex/gpt-6.2-sol', effort: 'low' }],
    ['create_worker', { title: 'W', task: 'x', provider: 'codex', model: 'gpt-6.2-sol', effort: 'low' }],
    ['create_workflow_maker', { task: 'x', ...codexSelection }],
  ]) {
    const result = await execute(hooks, fake, main, name, input);
    assert.equal(result.isError, true, name);
    assert.match(result.text, /Provider "codex" đang tạm tắt/, name);
    assert.match(result.text, /Chọn provider khác \(claude\)/, name);
    assert.match(result.text, /list_models/, name);
  }
  assert.equal(fake.children.length, 0);
  // Model chọn rõ của provider còn bật vẫn chạy.
  const ok = await execute(hooks, fake, main, 'create_worker', { title: 'W', task: 'x', agent: 'verifier', ...claudeSelection });
  assert.ok(!ok.isError, ok.text);
});

test('P6b: create_workflow_maker with a disabled default provider switches provider and says so', async (t) => {
  await withDisabled(t, ['claude']);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const result = await execute(hooks, fake, main, 'create_workflow_maker', { task: 'Tìm workflow.' });
  assert.ok(!result.isError, result.text);
  assert.match(fake.children[0].request.config.provider, /^codex\//);
  assert.match(result.text, /thay cho claude\/sonnet vì provider claude đang tạm tắt/);
});

test('P6b: agent() in a script switches a disabled default provider and rejects an explicit disabled one', async () => {
  const fake = fakePaseo();
  const log = await run(fake, `
    const viaDefault = await agent("a", { agentType: "verifier", includeProvider: true });
    const explicit = await agent("b", { agentType: "verifier", provider: "codex", model: "gpt-6.2-sol", effort: "low" });
    const qualified = await agent("c", { agentType: "verifier", model: "codex/gpt-6.2-sol", effort: "low" });
    return { viaDefault, explicit, qualified, enabledProviders };
  `, { disabledProviders: codexOff });
  assert.equal(log.value.viaDefault.provider, 'claude');
  assert.equal(log.value.explicit, null);
  assert.equal(log.value.qualified, null);
  assert.deepEqual(log.value.enabledProviders, ['claude']);
  assert.deepEqual(fake.children.map(({ request }) => request.config.provider.split('/')[0]), ['claude']);
  assert.match(fake.notifications[0].text, /Provider "codex" đang tạm tắt/);
  assert.match(fake.notifications[0].text, /thay cho codex\/sol vì provider codex đang tạm tắt/);

  // Bật lại: mặc định của verifier là codex như cũ và script thấy cả hai provider.
  const back = fakePaseo();
  const restored = await run(back, `return { r: await agent("a", { agentType: "verifier", includeProvider: true }), enabledProviders };`,
    { disabledProviders: () => [] });
  assert.equal(restored.value.r.provider, 'codex');
  assert.deepEqual(restored.value.enabledProviders, ['codex', 'claude']);
});

test('P6b: tắt hết provider thì bị bỏ qua ở runtime (không khoá plugin)', async () => {
  const fake = fakePaseo();
  const result = await run(fake, `return { r: await agent("a", { agentType: "verifier", includeProvider: true }), enabledProviders };`,
    { disabledProviders: () => ['codex', 'claude'] });
  assert.equal(result.value.r.provider, 'codex');
  assert.deepEqual(result.value.enabledProviders, ['codex', 'claude']);
});

test('P6b: review-verify with codex disabled verifies on the same provider with a different model and flags it; enabling restores cross-provider', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:review-verify' });
  const finding = { id: 'F1', severity: 'High', location: 'fixture.js', issue: 'Issue', evidence: 'Diff' };
  const make = () => fakePaseo({
    waitForFinish({ title }) {
      const response = title === 'Review diff' ? { findings: [finding] }
        : { verdicts: [{ id: 'F1', verdict: 'confirmed', evidence: 'Đã kiểm chứng' }] };
      return { status: 'idle', lastMessage: JSON.stringify(response) };
    },
  });

  const off = make();
  const disabledRun = await run(off, '', { workflow, args: { scope: 'Phạm vi cố định' }, disabledProviders: codexOff });
  assert.deepEqual(off.children.map(({ request }) => request.config.provider), [`claude/${opusModel}`, `claude/${sonnetModel}`]);
  assert.equal(disabledRun.value.verification, 'Kiểm chứng cùng provider (claude): provider khác không khả dụng.');
  assert.match(off.notifications[0].text, /sameProviderVerification: .*cùng provider claude, model claude-sonnet-5-5 \(bên tạo kết quả dùng claude-opus-5-5\)/);

  // Reviewer và verifier chọn rõ cùng provider: chỉ được phép khi còn một provider, và model phải khác.
  const pinned = make();
  const both = { reviewer: { provider: 'claude', model: opusModel, effort: 'high' }, verifier: { provider: 'claude', model: sonnetModel, effort: 'high' } };
  const allowed = await run(pinned, '', { workflow, args: { scope: 'Phạm vi cố định', ...both }, disabledProviders: codexOff });
  assert.equal(allowed.error, undefined);
  assert.deepEqual(pinned.children.map(({ request }) => request.config.provider), [`claude/${opusModel}`, `claude/${sonnetModel}`]);
  assert.equal(allowed.value.verification, 'Kiểm chứng cùng provider (claude): provider khác không khả dụng.');
  assert.match(pinned.notifications[0].text, /sameProviderVerification/);

  // Cùng provider, cùng model: không có "khác model" nên verifier bị từ chối, không chạy lén.
  const sameModel = make();
  const same = await run(sameModel, '', { workflow, disabledProviders: codexOff,
    args: { scope: 'Phạm vi cố định', reviewer: both.reviewer, verifier: { ...both.verifier, model: opusModel } } });
  assert.equal(sameModel.children.length, 1);
  assert.match(same.value.adjudication[0].reason, /chưa kiểm chứng/i);
  assert.match(sameModel.notifications[0].text, /phải dùng model khác bên tạo kết quả/);

  // Bật lại: hai provider chọn rõ trùng nhau lại là lỗi, và mặc định quay về cross-provider.
  const rejected = await run(make(), '', { workflow, args: { scope: 'Phạm vi cố định', ...both }, disabledProviders: () => [] });
  assert.match(rejected.error, /provider khác reviewer/);
  const on = make();
  const normal = await run(on, '', { workflow, args: { scope: 'Phạm vi cố định' }, disabledProviders: () => [] });
  assert.deepEqual(on.children.map(({ request }) => request.config.provider), [`claude/${opusModel}`, 'codex/gpt-6.2-sol']);
  assert.equal(normal.value.verification, undefined);
  assert.doesNotMatch(on.notifications[0].text, /sameProviderVerification/);
});

test('P6b: fix-bug with codex disabled verifies on the same provider with a different model than the fixer, and re-enabling brings back the provider error', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:fix-bug' });
  const off = fixBugFake();
  const result = await run(off, '', { workflow, args: fixArgs, disabledProviders: codexOff });
  const fixer = off.children.find(({ request }) => request.title.startsWith('Sửa lần')).request.config.provider;
  const verify = off.children.find(({ request }) => request.title === 'Verify chéo').request.config.provider;
  assert.equal(fixer, `claude/${sonnetModel}`);
  assert.equal(verify, `claude/${opusModel}`);
  assert.ok(result.value.unknownRisk.some((risk) => /Verify cùng provider \(claude\)/.test(risk)));
  assert.match(off.notifications[0].text, /sameProviderVerification/);

  const claudeBoth = { fixer: { provider: 'claude', model: sonnetModel, effort: 'medium' }, verifier: { provider: 'claude', model: opusModel, effort: 'high' } };
  const pinned = await run(fixBugFake(), '', { workflow, args: { ...fixArgs, ...claudeBoth }, disabledProviders: codexOff });
  assert.equal(pinned.error, undefined);
  const back = await run(fixBugFake(), '', { workflow, args: { ...fixArgs, ...claudeBoth }, disabledProviders: () => [] });
  assert.match(back.error, /provider khác bên sửa/);
});

test('P6b: the P6 scripts security-audit, plan-redteam and implement-verify accept same-provider explicit pairs only while one provider is on', async () => {
  const pairs = {
    'utracode:security-audit': { scanner: { provider: 'claude', model: opusModel, effort: 'high' }, verifier: { provider: 'claude', model: sonnetModel, effort: 'high' } },
    'utracode:plan-redteam': { reviewer: { provider: 'claude', model: opusModel, effort: 'high' }, verifier: { provider: 'claude', model: sonnetModel, effort: 'high' } },
    'utracode:implement-verify': { implementer: { provider: 'claude', model: sonnetModel, effort: 'medium' }, tester: { provider: 'claude', model: opusModel, effort: 'high' }, reviewer: { provider: 'claude', model: opusModel, effort: 'high' } },
  };
  const needed = {
    'utracode:security-audit': { scope: 'src/' },
    'utracode:plan-redteam': { plan: 'Plan ngắn.' },
    'utracode:implement-verify': { task: 'Làm X', acceptance: 'Y đúng' },
  };
  for (const [name, selections] of Object.entries(pairs)) {
    const workflow = await loadWorkflow(tmpdir(), { name });
    const args = { ...needed[name], ...selections };
    // Hai bên cùng provider bị chặn khi còn ≥2 provider: lỗi nằm trước mọi agent.
    const enabled = fakePaseo();
    const blocked = await run(enabled, '', { workflow, args, disabledProviders: () => [] });
    assert.match(blocked.error ?? '', /Chọn provider khác/, name);
    assert.equal(enabled.children.length, 0, name);
    // Còn một provider: không còn lỗi chọn provider ở đầu script (script chạy tiếp tới agent đầu tiên).
    const disabled = fakePaseo({ waitForFinish: () => ({ status: 'idle', lastMessage: '{}' }) });
    const passed = await run(disabled, '', { workflow, args, disabledProviders: codexOff });
    assert.doesNotMatch(passed.error ?? '', /Chọn provider khác/, name);
  }
});

test('P6b: Main and Worker instructions carry one line naming disabled providers only while any are disabled', async (t) => {
  const library = await withDisabled(t, ['codex']);
  const { hooks } = pluginHooks(t);
  const promptFor = async (metadata) => {
    const opened = await hooks.get('agent.open.before')({
      request: { purpose: 'interactive', workspaceId, tools: [], metadata, cwd: tmpdir() },
    }, { paseo: fakePaseo().paseo });
    return (opened.appendSystemPrompt ?? []).join('\n');
  };
  const lines = (text) => text.split('\n').filter((line) => line.startsWith('Provider đang tạm tắt'));
  for (const metadata of [{}, { [workerDepthKey]: 1 }, { [workerDepthKey]: maxWorkerDepth }]) {
    const found = lines(await promptFor(metadata));
    assert.equal(found.length, 1, JSON.stringify(metadata));
    assert.match(found[0], /Provider đang tạm tắt: codex\. Chỉ dùng claude;/);
  }
  await library.settings.saveDisabledProviders([]);
  for (const metadata of [{}, { [workerDepthKey]: 1 }]) assert.equal(lines(await promptFor(metadata)).length, 0);
});

test('P6b: after a 429 the fallback model never goes back to a disabled provider', async () => {
  const fake = fakePaseo({
    waitForFinish({ config }) {
      return config.provider === 'claude/claude-sonnet-5-5' ? { status: 'error', error: 'HTTP 429' } : { status: 'idle', lastMessage: 'ok' };
    },
  });
  const result = await run(fake, `return await agent("a", { agentType: "verifier" });`, { disabledProviders: codexOff });
  assert.equal(result.value, 'ok');
  const providers = fake.children.map(({ request }) => request.config.provider);
  assert.equal(providers.length, 2);
  assert.ok(providers.every((provider) => provider.startsWith('claude/')), providers.join());
  assert.notEqual(providers[0], providers[1]);
});

// ---- P7: optimize-metric ----
const optHead = 'a'.repeat(40);
const optRun = (value) => ({ ran: true, exitCode: 0, output: `bench: ${value} ms`, value });
const optPre = (patch = {}) => ({
  head: optHead, branch: 'opt/x', branchCreated: false, dirtyPaths: [], unmerged: false, dirtyAfter: [],
  logPath: '/repo/.git/utracode-optimize/opt-x.tsv', logInsideTree: false, priorLog: '',
  metricRuns: [optRun(100), optRun(100)], guard: { ran: true, exitCode: 0, output: 'ok' }, reason: '', ...patch,
});
const optArgs = { metricCommand: 'npm run bench', direction: 'lower', scope: ['src/'], iterations: 1, guardCommand: 'npm test' };
// Mỗi agent tốn 8 token để script phân biệt vòng mới (token tăng) với vòng replay từ cache (token không đổi).
const optRespond = (handler) => fakePaseo({
  waitForFinish(request) {
    return { status: 'idle', lastMessage: JSON.stringify(handler(request.title, request)), final: { lastUsage: { inputTokens: 5, outputTokens: 3 } } };
  },
});
// `head` là HEAD của repo giả lúc bắt đầu (run resume phải khớp HEAD sau các vòng keep đã cache).
function optFake({ head: startHead = optHead, ...overrides } = {}) {
  let head = startHead;
  let measured = 0;
  const r = {
    pre: optPre(),
    propose: (n) => ({ status: 'changed', description: `thay đổi ${n}`, hypothesis: 'h', files: ['src/a.ts'], question: '' }),
    measure: (n) => 100 - 10 * n,
    dirty: [' M src/a.ts'],
    guard: () => ({ ran: true, exitCode: 0, output: 'pass 12' }),
    remeasure: (n, value) => value,
    commit: (n) => ({ sha: String(n).repeat(40), branch: 'opt/x', message: `perf: thay đổi ${n}`, treeClean: true, logAppended: true, failure: '' }),
    discard: (n, current) => ({ restored: true, head: current, dirtyPaths: [], logAppended: true, failure: '' }),
    ...overrides,
  };
  return optRespond((title) => {
    if (title === 'Preflight') return r.pre;
    const [, n, step] = title.match(/^Vòng (\d+): (.+)$/) ?? [];
    const k = Number(n);
    if (step === 'thay đổi') return r.propose(k);
    if (step === 'đo') {
      measured = r.measure(k);
      return { head, dirtyPaths: r.dirty, ran: true, exitCode: 0, output: `bench: ${measured} ms`, value: measured };
    }
    if (step === 'guard') return r.guard(k);
    if (step === 'đo lại') {
      const value = r.remeasure(k, measured);
      return { head, ran: true, exitCode: 0, output: `bench: ${value} ms`, value };
    }
    if (step === 'giữ') {
      const out = r.commit(k);
      if (out?.sha) head = out.sha;
      return out;
    }
    if (step === 'bỏ') return r.discard(k, head);
  });
}
const optLoad = () => loadWorkflow(tmpdir(), { name: 'utracode:optimize-metric' });
const optSteps = (fake, round) => titlesOf(fake).filter((title) => title.startsWith(`Vòng ${round}: `)).map((title) => title.split(': ')[1]);
const optLogLine = (fake, title) => requestOf(fake, title).prompt.match(/THÊM ĐÚNG MỘT dòng sau[^:]*: (.*)\n/)[1].split('\t');
async function optStart(t, fake, args, resumeFromRunId) {
  const { start, completed } = await resumeFixture(t, fake);
  return completed(await start({ scriptPath: undefined, name: 'utracode:optimize-metric', args, ...(resumeFromRunId ? { resumeFromRunId } : {}) }));
}

test('optimize-metric preflight returns no_run without starting any round when the tree is dirty, on main, the metric fails or the log would dirty the tree', async () => {
  const workflow = await optLoad();
  for (const [label, pre, pattern] of [
    ['cây bẩn', optPre({ dirtyPaths: ['?? plans/'] }), /Working tree chưa sạch/],
    ['đang ở main', optPre({ branch: 'main' }), /nhánh main/],
    ['đang ở master', optPre({ branch: 'master' }), /nhánh master/],
    ['detached', optPre({ branch: '' }), /detached/],
    ['merge dở', optPre({ unmerged: true }), /merge\/rebase/],
    ['lệnh đo lỗi', optPre({ metricRuns: [{ ...optRun(100), exitCode: 2 }, optRun(100)] }), /Lệnh đo không chạy được/],
    ['số bịa không có trong output', optPre({ metricRuns: [{ ...optRun(100), value: 42 }, optRun(100)] }), /Lệnh đo không chạy được/],
    ['log trong cây', optPre({ logInsideTree: true }), /logPath/],
    ['lệnh đo sinh tệp', optPre({ dirtyAfter: ['?? bench.out'] }), /làm bẩn cây.*bench\.out/],
  ]) {
    const fake = optFake({ pre });
    const result = await run(fake, '', { workflow, args: optArgs });
    assert.equal(result.value.status, 'no_run', label);
    assert.match(result.value.reason, pattern, label);
    assert.deepEqual(titlesOf(fake), ['Preflight'], label);
  }
  const fake = optFake({ pre: optPre({ branch: 'main' }) });
  await run(fake, '', { workflow, args: { ...optArgs, branch: 'opt/new' } });
  assert.match(requestOf(fake, 'Preflight').prompt, /git switch -c "opt\/new"/);
  assert.match(requestOf(fake, 'Preflight').prompt, /dirtyPaths rỗng/);
});

test('optimize-metric keeps a round only after another agent re-measures it, then commits only that round and updates the baseline', async () => {
  const workflow = await optLoad();
  const fake = optFake();
  const result = await run(fake, '', { workflow, args: { ...optArgs, iterations: 2 } });
  assert.deepEqual(titlesOf(fake).slice(0, 6), ['Preflight', 'Vòng 1: thay đổi', 'Vòng 1: đo', 'Vòng 1: guard', 'Vòng 1: đo lại', 'Vòng 1: giữ']);
  const value = result.value;
  assert.equal(value.status, 'done');
  assert.equal(value.outcome, 'complete');
  for (const key of ['outcome', 'candidate', 'scope', 'verification', 'unknownRisk', 'ownership']) assert.ok(key in value, key);
  assert.equal(value.verification.baselineInitial.value, 100);
  assert.equal(value.verification.baselineFinal.value, 80);
  assert.deepEqual(value.verification.keptCommits.map(({ sha, before, after }) => [sha, before, after]), [['1'.repeat(40), 100, 90], ['2'.repeat(40), 90, 80]]);
  assert.deepEqual(value.candidate, { sha: '2'.repeat(40), base: optHead, branch: 'opt/x' });
  assert.equal(value.scope.range, `${optHead}..${'2'.repeat(40)}`);
  assert.deepEqual(value.verification.rounds.map(({ decision, baseline, metric, remeasure }) => [decision, baseline, metric, remeasure]), [['keep', 100, 90, 90], ['keep', 90, 80, 80]]);
  // Đo lại ở agent khác provider với implementer và không biết số của lần đo trước.
  assert.match(requestOf(fake, 'Vòng 1: thay đổi').config.provider, /^claude\//);
  assert.match(requestOf(fake, 'Vòng 1: đo lại').config.provider, /^codex\//);
  assert.ok(!requestOf(fake, 'Vòng 1: đo lại').prompt.includes('90'));
  const commit = requestOf(fake, 'Vòng 1: giữ').prompt;
  assert.match(commit, /KHÔNG push/);
  assert.match(commit, /- src\/a\.ts/);
  assert.match(commit, /git add -- <path>/);
  assert.match(requestOf(fake, 'Vòng 2: thay đổi').prompt, /Baseline hiện tại: 90/);
  assert.match(requestOf(fake, 'Vòng 1: thay đổi').prompt, /KHÔNG commit/);
});

test('optimize-metric discards when the re-measure disagrees with the first measure and restores only the scope', async () => {
  const workflow = await optLoad();
  const fake = optFake({ remeasure: (n, value) => value + 5 });
  const result = await run(fake, '', { workflow, args: optArgs });
  assert.deepEqual(optSteps(fake, 1), ['thay đổi', 'đo', 'guard', 'đo lại', 'bỏ']);
  assert.ok(!titlesOf(fake).includes('Vòng 1: giữ'));
  const [row] = result.value.verification.rounds;
  assert.equal(row.decision, 'discard');
  assert.match(row.reason, /Đo lại lệch: 90 vs 95/);
  assert.equal(result.value.verification.keptCommits.length, 0);
  assert.equal(result.value.candidate.sha, optHead);
  const restore = requestOf(fake, 'Vòng 1: bỏ').prompt;
  assert.match(restore, /git restore --source=HEAD --staged --worktree -- "src\/"/);
  assert.match(restore, /Không dùng git reset --hard, git clean/);
  // Đo lại khớp nhưng không còn tốt hơn baseline quá minDelta thì cũng discard.
  const slim = optFake({ measure: () => 70, remeasure: () => 70 });
  const slimResult = await run(slim, '', { workflow, args: { ...optArgs, minDelta: 40 } });
  assert.equal(slimResult.value.verification.rounds[0].decision, 'discard');
  assert.match(slimResult.value.verification.rounds[0].reason, /Không tốt hơn baseline quá minDelta/);
});

test('optimize-metric runs the guard before the keep decision and discards on a red guard without re-measuring', async () => {
  const workflow = await optLoad();
  const fake = optFake({ guard: () => ({ ran: true, exitCode: 1, output: 'FAIL src/a.test.ts' }) });
  const result = await run(fake, '', { workflow, args: optArgs });
  assert.deepEqual(optSteps(fake, 1), ['thay đổi', 'đo', 'guard', 'bỏ']);
  const [row] = result.value.verification.rounds;
  assert.equal(row.decision, 'discard');
  assert.equal(row.guard, 'fail');
  assert.match(row.reason, /Guard đỏ \(exit 1\).*FAIL src\/a\.test\.ts/);
  // Guard không chạy khi số đo chưa tốt hơn (đã chắc chắn discard), và bỏ hẳn khi không có guardCommand.
  const flat = optFake({ measure: () => 100 });
  const flatResult = await run(flat, '', { workflow, args: optArgs });
  assert.deepEqual(optSteps(flat, 1), ['thay đổi', 'đo', 'bỏ']);
  assert.equal(flatResult.value.verification.rounds[0].guard, 'skipped');
  const noGuard = optFake();
  const { guardCommand, ...withoutGuard } = optArgs;
  const noGuardResult = await run(noGuard, '', { workflow, args: withoutGuard });
  assert.ok(!titlesOf(noGuard).includes('Vòng 1: guard'));
  assert.equal(noGuardResult.value.verification.rounds[0].guard, 'none');
  assert.match(noGuardResult.value.unknownRisk.join('\n'), /Không có guard/);
});

test('optimize-metric needs a decision for a red baseline guard, a noisy metric, a boundary, a dirty tree after discard and a failed commit', async () => {
  const workflow = await optLoad();
  const idOf = async (fake, args = optArgs) => (await run(fake, '', { workflow, args })).value.questions[0].id;
  const red = optFake({ pre: optPre({ guard: { ran: true, exitCode: 1, output: 'FAIL' } }) });
  assert.equal(await idOf(red), 'opt-guard');
  assert.deepEqual(titlesOf(red), ['Preflight']);
  const noisy = optFake({ pre: optPre({ metricRuns: [optRun(100), optRun(130)] }) });
  assert.equal(await idOf(noisy), 'opt-noisy');
  assert.deepEqual(titlesOf(noisy), ['Preflight']);
  assert.equal((await run(optFake({ pre: optPre({ metricRuns: [optRun(100), optRun(130)] }) }), '', { workflow, args: { ...optArgs, minDelta: 30 } })).value.status, 'done');
  assert.equal(await idOf(optFake({ propose: () => ({ status: 'blocked', description: '', hypothesis: '', files: [], question: 'Đổi schema?' }) })), 'opt-boundary-r1');
  assert.equal(await idOf(optFake({ measure: () => 100, discard: (n, head) => ({ restored: true, head, dirtyPaths: ['?? build/out.js'], logAppended: true, failure: '' }) })), 'opt-dirty-r1');
  assert.equal(await idOf(optFake({ commit: () => ({ sha: '', branch: 'opt/x', message: '', treeClean: false, logAppended: false, failure: 'hook lỗi' }) })), 'opt-commit-r1');
  assert.equal(await idOf(optFake({ commit: () => ({ sha: optHead, branch: 'opt/x', message: 'x', treeClean: true, logAppended: true, failure: '' }) })), 'opt-commit-r1');
  const noIdea = await run(optFake({ propose: () => ({ status: 'no_idea', description: '', hypothesis: '', files: [], question: '' }) }), '', { workflow, args: optArgs });
  assert.equal(noIdea.value.outcome, 'no_more_ideas');
});

test('optimize-metric rejects numbers missing from the raw output, unchanged trees, out-of-scope edits and repeated changes', async () => {
  const workflow = await optLoad();
  const reasonOf = async (overrides, args = optArgs) => (await run(optFake(overrides), '', { workflow, args })).value.verification.rounds[0].reason;
  const fabricated = optRespond((title) => {
    if (title === 'Preflight') return optPre();
    if (title.endsWith('thay đổi')) return { status: 'changed', description: 'x', hypothesis: 'h', files: ['src/a.ts'], question: '' };
    if (title.endsWith(': đo')) return { head: optHead, dirtyPaths: [' M src/a.ts'], ran: true, exitCode: 0, output: 'bench: 90 ms', value: 10 };
    return { restored: true, head: optHead, dirtyPaths: [], logAppended: true, failure: '' };
  });
  assert.match((await run(fabricated, '', { workflow, args: optArgs })).value.verification.rounds[0].reason, /Phép đo không hợp lệ/);
  assert.match(await reasonOf({ dirty: [] }), /Không có thay đổi nào/);
  assert.match(await reasonOf({ dirty: [' M src/a.ts', ' M package.json'] }), /ngoài scope: package\.json/);
  assert.doesNotMatch(await reasonOf({ dirty: ['?? src/new/file.ts'] }, { ...optArgs, scope: ['src/**/*.ts'] }), /ngoài scope/);
  assert.match(await reasonOf({ dirty: ['?? lib/x.ts'] }, { ...optArgs, scope: ['src/**/*.ts'] }), /ngoài scope: lib\/x\.ts/);
  // Lặp lại thay đổi đã thử (khác hoa/thường, khoảng trắng): discard ngay, không đo.
  const repeat = optFake({ measure: () => 100, propose: (n) => ({ status: 'changed', description: n === 1 ? 'Inline  hàm hot' : 'inline hàm HOT', hypothesis: 'h', files: ['src/a.ts'], question: '' }) });
  const result = await run(repeat, '', { workflow, args: { ...optArgs, iterations: 2 } });
  assert.deepEqual(optSteps(repeat, 2), ['thay đổi', 'bỏ']);
  assert.match(result.value.verification.rounds[1].reason, /Lặp lại thay đổi đã thử ở vòng 1/);
});

test('optimize-metric writes one complete log row per round and the restore/commit agents are told to append it outside the working tree', async () => {
  const workflow = await optLoad();
  const fake = optFake({ measure: (n) => (n === 1 ? 90 : 100) });
  await run(fake, '', { workflow, args: { ...optArgs, iterations: 2 } });
  const columns = ['round', 'decision', 'metric', 'baseline', 'delta', 'guard', 'remeasure', 'commit', 'files', 'change', 'reason'];
  const keep = optLogLine(fake, 'Vòng 1: giữ');
  assert.equal(keep.length, columns.length);
  assert.deepEqual(keep.slice(0, 10), ['1', 'keep', '90', '100', '10', 'pass', '90', '{{SHA}}', 'src/a.ts', 'thay đổi 1']);
  assert.match(keep[10], /Tốt hơn baseline 100 → 90/);
  const discard = optLogLine(fake, 'Vòng 2: bỏ');
  assert.equal(discard.length, columns.length);
  assert.deepEqual(discard.slice(0, 10), ['2', 'discard', '100', '90', '-10', 'skipped', '-', '-', 'src/a.ts', 'thay đổi 2']);
  assert.match(discard[10], /Không tốt hơn baseline quá minDelta/);
  const prompt = requestOf(fake, 'Vòng 2: bỏ').prompt;
  assert.ok(prompt.includes(columns.join('\t')));
  assert.match(prompt, /\.git\/utracode-optimize\/opt-x\.tsv/);
  assert.match(requestOf(fake, 'Preflight').prompt, /git rev-parse --git-path utracode-optimize/);
  assert.match(requestOf(fake, 'Preflight').prompt, /ngoài working tree/);
});

test('optimize-metric hands the round log to the implementer so it never repeats an attempt, including the log of earlier runs', async () => {
  const workflow = await optLoad();
  const fake = optFake({ pre: optPre({ priorLog: 'round\tdecision\n1\tdiscard\tthử memoize hàm parse' }), measure: (n) => (n === 1 ? 90 : 100) });
  await run(fake, '', { workflow, args: { ...optArgs, iterations: 3 } });
  const first = requestOf(fake, 'Vòng 1: thay đổi').prompt;
  assert.match(first, /thử memoize hàm parse/);
  assert.match(first, /KHÔNG lặp lại thay đổi đã thử/);
  const third = requestOf(fake, 'Vòng 3: thay đổi').prompt;
  assert.match(third, /vòng 1: keep \| thay đổi 1 \| files: src\/a\.ts \| metric 90 \(baseline 100, Δ 10\)/);
  assert.match(third, /vòng 2: discard \| thay đổi 2/);
  assert.match(third, /thử memoize hàm parse/);
  assert.match(third, /KHÔNG sửa lệnh đo, guard, test/);
});

test('optimize-metric returns continue after perRun rounds and resume replays the cache, does not count it, and carries on with the next round', async (t) => {
  const first = optFake({ measure: () => 100 });
  const args = { ...optArgs, iterations: 5, perRun: 2 };
  const one = await optStart(t, first, args);
  assert.equal(one.value.status, 'continue');
  assert.equal(one.value.nextRound, 3);
  assert.equal(one.value.verification.rounds.length, 2);
  assert.match(one.value.resume, /resumeFromRunId/);
  assert.match(one.value.resume, /CÙNG args/);
  assert.equal(titlesOf(first).filter((title) => title.endsWith('thay đổi')).length, 2);

  const second = optFake({ measure: () => 100 });
  const two = await optStart(t, second, args, one.id);
  assert.equal(two.value.status, 'continue');
  assert.equal(two.value.nextRound, 5);
  assert.equal(two.value.verification.rounds.length, 4);
  assert.match(two.text, /bước dùng cache/);
  // Preflight và vòng 1–2 dùng cache: chỉ vòng 3–4 chạy lại, vòng 3 thấy log của vòng 1–2.
  assert.deepEqual(titlesOf(second), ['Vòng 3: thay đổi', 'Vòng 3: đo', 'Vòng 3: bỏ', 'Vòng 4: thay đổi', 'Vòng 4: đo', 'Vòng 4: bỏ']);
  assert.match(requestOf(second, 'Vòng 3: thay đổi').prompt, /vòng 2: discard \| thay đổi 2/);

  const third = optFake({ measure: () => 100 });
  const three = await optStart(t, third, args, two.id);
  assert.equal(three.value.status, 'done');
  assert.equal(three.value.outcome, 'complete');
  assert.deepEqual(titlesOf(third), ['Vòng 5: thay đổi', 'Vòng 5: đo', 'Vòng 5: bỏ']);
  assert.equal(three.value.verification.rounds.length, 5);
});

test('optimize-metric stops after ten consecutive discards even across resumed runs, and a kept round resets the count', async (t) => {
  const args = { ...optArgs, iterations: 30, perRun: 8 };
  const first = optFake({ measure: () => 100 });
  const one = await optStart(t, first, args);
  assert.equal(one.value.status, 'continue');
  assert.equal(one.value.nextRound, 9);
  const second = optFake({ measure: () => 100 });
  const two = await optStart(t, second, args, one.id);
  assert.equal(two.value.status, 'done');
  assert.equal(two.value.outcome, 'plateau');
  assert.match(two.value.verification.stoppedBecause, /10 lần discard liên tiếp \(vòng 1–10\)/);
  assert.equal(two.value.verification.rounds.length, 10);
  assert.equal(titlesOf(second).filter((title) => title.endsWith('thay đổi')).length, 2);
  // Vòng 4 giữ được nên đếm lại: 10 discard liên tiếp là vòng 5–14.
  const measure = (n) => (n === 4 ? 90 : 100);
  const reset1 = await optStart(t, optFake({ measure }), args);
  assert.equal(reset1.value.status, 'continue');
  const reset2 = await optStart(t, optFake({ measure, head: '4'.repeat(40) }), args, reset1.id);
  assert.equal(reset2.value.outcome, 'plateau');
  assert.match(reset2.value.verification.stoppedBecause, /vòng 5–14/);
  assert.equal(reset2.value.verification.rounds.length, 14);
});

test('optimize-metric stops before another round when the token budget cannot cover one', async () => {
  const workflow = await optLoad();
  const fake = optFake();
  const result = await run(fake, '', { workflow, args: { ...optArgs, iterations: 4 }, maxTokens: 60 });
  assert.equal(result.value.outcome, 'budget');
  assert.equal(result.value.verification.rounds.length, 1);
  assert.match(result.value.verification.stoppedBecause, /Ngân sách token/);
});

test('optimize-metric validates args and provider selection before any agent runs', async () => {
  const workflow = await optLoad();
  const bad = async (patch, pattern) => {
    const fake = optFake();
    const result = await run(fake, '', { workflow, args: { ...optArgs, ...patch } });
    assert.match(result.error, pattern, JSON.stringify(patch));
    assert.equal(fake.children.length, 0);
  };
  await bad({ metricCommand: '' }, /args\.metricCommand/);
  await bad({ direction: 'up' }, /args\.direction/);
  await bad({ scope: undefined }, /args\.scope/);
  await bad({ scope: ['../etc'] }, /args\.scope/);
  await bad({ scope: ['/abs'] }, /args\.scope/);
  await bad({ scope: ['src; rm -rf x'] }, /args\.scope/);
  await bad({ iterations: 0 }, /args\.iterations/);
  await bad({ perRun: 9 }, /args\.perRun/);
  await bad({ minDelta: -1 }, /args\.minDelta/);
  await bad({ logPath: '../x' }, /args\.logPath/);
  await bad({ branch: 'main' }, /args\.branch/);
  await bad({ implementer: codexSelection, verifier: codexSelection }, /provider khác implementer cho verifier/);
  const pinned = optFake();
  await run(pinned, '', { workflow, args: { ...optArgs, implementer: codexSelection } });
  assert.match(requestOf(pinned, 'Vòng 1: đo lại').config.provider, /^claude\//);
});

test('P7 optimize-metric script and optimize-loop.md are bundled and the implementer points at them', async (t) => {
  const { hooks } = pluginHooks(t);
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const read = await execute(hooks, fakePaseo(), main, 'read_agent_reference', { agent: 'implementer', path: 'optimize-loop.md' });
  assert.ok(!read.isError, read.text);
  for (const needle of ['git restore', 'minDelta', 'round', 'Không lặp lại', 'perRun', 'plateau', 'writer-rules.md']) assert.ok(read.text.includes(needle), needle);
  assert.match(agentProfiles.implementer.systemPrompt, /optimize-loop\.md/);
  assert.ok(await loadWorkflow(tmpdir(), { name: 'utracode:optimize-metric' }));
});

test('review fixes: decisions are round-scoped so a resume keeps measure/guard/re-measure tied to the proposal, and never commits an unmeasured change', async (t) => {
  const args = { ...optArgs, iterations: 4 };
  const measure = (n) => (n === 1 ? 90 : 100);
  const propose = (n) => (n === 2 ? { status: 'blocked', description: '', hypothesis: '', files: [], question: 'Đổi schema?' } : { status: 'changed', description: `thay đổi ${n}`, hypothesis: 'h', files: ['src/a.ts'], question: '' });
  const first = optFake({ measure, propose });
  const one = await optStart(t, first, args);
  assert.equal(one.value.questions[0].id, 'opt-boundary-r2');
  // Resume kèm decisions: vòng 1 (đã keep) phải trúng cache hoàn toàn; chỉ từ vòng 2 mới thấy quyết định.
  const second = optFake({ measure, head: '1'.repeat(40), commit: (n) => ({ sha: String(n).repeat(40), branch: 'opt/x', message: 'x', treeClean: true, logAppended: true, failure: '' }) });
  const two = await optStart(t, second, { ...args, decisions: { 'opt-boundary-r2': 'Được đổi schema' } }, one.id);
  assert.equal(two.value.status, 'done');
  assert.ok(!titlesOf(second).some((title) => title.startsWith('Vòng 1: ')), titlesOf(second).join());
  assert.match(requestOf(second, 'Vòng 2: thay đổi').prompt, /opt-boundary-r2: Được đổi schema/);
  assert.doesNotMatch(requestOf(second, 'Vòng 2: thay đổi').prompt, /opt-boundary-r1/);
  // Mỗi bước đo/guard/đo lại nêu thay đổi của vòng nên đổi đề xuất thì không dùng lại số đo cũ.
  assert.match(requestOf(second, 'Vòng 2: đo').prompt, /thay đổi: thay đổi 2/);
  assert.equal(two.value.verification.keptCommits.length, 1);
});

test('review fixes: scope with brackets cannot crash the run, the changed files come from the committed paths, and a missing log line is reported', async () => {
  const workflow = await optLoad();
  const odd = await run(optFake(), '', { workflow, args: { ...optArgs, scope: ['src/['] } });
  assert.equal(odd.value.status, 'done');
  const fake = optFake({ propose: (n) => ({ status: 'changed', description: 'x', hypothesis: 'h', files: ['claimed/other.ts'], question: '' }),
    commit: (n) => ({ sha: '1'.repeat(40), branch: 'opt/x', message: 'x', treeClean: true, logAppended: false, failure: '' }) });
  const result = await run(fake, '', { workflow, args: optArgs });
  assert.deepEqual(result.value.scope.changedFiles, ['src/a.ts']);
  assert.match(result.value.unknownRisk.join('\n'), /chưa ghi được dòng log của vòng 1/);
  // Discard khi implementer tạo file mới trước bước đo: restore nhận lệnh xoá mọi file untracked trong scope.
  const failed = optFake({ propose: () => ({ status: 'failed', description: 'x', hypothesis: '', files: [], question: '' }) });
  await run(failed, '', { workflow, args: optArgs });
  assert.match(requestOf(failed, 'Vòng 1: bỏ').prompt, /mọi file untracked.*NẰM TRONG phạm vi/);
});

test('P8 workflows load with valid frontmatter, and the new explorer and doc-writer references are bundled and readable', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const call = (name, input) => execute(hooks, fake, main, name, input);

  const listed = await call('read_workflow', {});
  const bodies = {};
  for (const id of ['explore-codebase', 'update-documentation', 'brainstorm', 'research', 'retro']) {
    assert.match(listed.text, new RegExp(`^- ${id} — `, 'm'), id);
    const read = await call('read_workflow', { id });
    assert.ok(!read.isError, read.text);
    assert.ok(read.text.split('\n').length < 150, id);
    assert.match(read.text, /^description: ".+"$/m, id);
    const lead = read.text.match(/^agent: (\S+)/m)?.[1];
    assert.ok(agentProfiles[lead], `${id}: lead ${lead}`);
    for (const member of read.text.matchAll(/^ {2}- agent: (\S+)/gm)) assert.ok(agentProfiles[member[1]], `${id}: member ${member[1]}`);
    bodies[id] = read.text;
  }
  assert.deepEqual(['explore-codebase', 'research'].map((id) => bodies[id].match(/^agent: (\S+)/m)[1]), ['explorer', 'explorer']);
  assert.equal(bodies.brainstorm.match(/^agent: (\S+)/m)[1], 'planner');
  assert.equal(bodies.retro.match(/^agent: (\S+)/m)[1], 'doc-writer');

  for (const [id, needles] of Object.entries({
    'explore-codebase': ['Quick', 'Standard', 'Deep', 'không chồng nhau', 'tối đa 4', 'local', 'upstream', 'docs đúng version', 'Relevant files', 'Unresolved questions', 'recon-protocol.md', 'research-brief-template.md'],
    'update-documentation': ['init', 'update', 'summarize', 'tối đa 5', 'Không viết code', 'docs.maxLoc', 'link', 'docs-modes.md'],
    brainstorm: ['Cấm triển khai', 'Main tự chạy', 'tối đa 5 câu', '2–3 phương án', 'Tranh luận', '[CẦN QUYẾT ĐỊNH]', 'plan-changes', 'planner'],
    research: ['Chỉ nguồn gốc', 'tối đa khoảng 5', 'trích nguồn', 'plans/reports/', 'không có Write/Edit', 'doc-writer', 'Unresolved questions'],
    retro: ['sprint', 'session', 'N/A', 'Không bịa số', 'Điều hướng', 'Automated check', 'cơ học', 'phán đoán', 'Steering file', 'Tool economy', 'No-op', 'Quyền truy cập thông tin', 'High', 'Mode cơ chế', 'read_workflow_result', 'Accept/Reject/Defer', 'verifier lật', 'mẫu nhỏ', 'tối ưu nhầm metric', 'không tự sửa', 'uncertain', 'axis'],
  })) {
    for (const needle of needles) assert.ok(bodies[id].toLowerCase().includes(needle.toLowerCase()), `${id}: ${needle}`);
  }

  for (const [agent, files] of Object.entries({
    explorer: ['recon-protocol.md', 'research-brief-template.md'],
    'doc-writer': ['docs-modes.md'],
  })) {
    const refs = await call('read_agent_reference', { agent });
    for (const file of files) {
      assert.match(refs.text, new RegExp(`^- ${file.replace('.', '\\.')}$`, 'm'), file);
      assert.ok(agentReferences[agent][file].length > 500, file);
      const read = await call('read_agent_reference', { agent, path: file });
      assert.ok(!read.isError, read.text);
      assert.equal(read.text, agentReferences[agent][file], file);
    }
    assert.ok(agentProfiles[agent].systemPrompt.split('\n').length < 150, agent);
  }
  const recon = agentReferences.explorer['recon-protocol.md'];
  for (const needle of ['Quick', 'Standard', 'Deep', 'Reuse local', 'Upstream', 'Docs đúng version', 'không có nghĩa là "không có"', 'Red flags']) assert.ok(recon.includes(needle), needle);
  const modes = agentReferences['doc-writer']['docs-modes.md'];
  for (const needle of ['Mode init', 'Mode update', 'Mode summarize', '**tối đa 5**', 'Validate link']) assert.ok(modes.includes(needle), needle);

  // create_worker liệt kê tên tệp nhưng không nhúng nội dung.
  const created = await call('create_worker', { ...workerInput, agent: 'explorer', provider: 'claude', model: 'claude-haiku-5-5', effort: 'low' });
  assert.ok(!created.isError, created.text);
  const { systemPrompt } = fake.children.at(-1).request.config;
  assert.match(systemPrompt, /^- recon-protocol\.md$/m);
  assert.doesNotMatch(systemPrompt, /Red flags/);
});

// --- allowSubWorkers (O7) và prompt ủy quyền không trùng (O1/O2) ---
const openTools = async (hooks, fake, metadata) => {
  const request = { workspaceId, metadata, purpose: 'interactive', tools: [], appendSystemPrompt: [] };
  const opened = await hooks.get('agent.open.before')({ request }, { paseo: fake.paseo });
  return { names: opened.tools.map(({ name }) => name), appended: opened.appendSystemPrompt.join('\n\n') };
};
const occurrences = (text, needle) => text.split(needle).length - 1;

test('allowSubWorkers=false: harness gives the child no create_worker, and execute refuses if called anyway', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const create = (input, agent = main) => execute(hooks, fake, agent, 'create_worker', { ...workerInput, ...claudeSelection, ...input });

  // Mặc định giữ hành vi cũ: con tầng 1 vẫn có create_worker.
  assert.ok(!(await create({})).isError);
  assert.equal(fake.children[0].request.metadata[noSubWorkersKey], undefined);
  assert.ok((await openTools(hooks, fake, fake.children[0].request.metadata)).names.includes('create_worker'));

  const locked = await create({ allowSubWorkers: false });
  assert.ok(!locked.isError, locked.text);
  const metadata = fake.children[1].request.metadata;
  assert.equal(metadata[noSubWorkersKey], true);
  assert.equal(metadata[workerDepthKey], 1);
  const { names, appended } = await openTools(hooks, fake, metadata);
  assert.ok(!names.includes('create_worker'));
  assert.match(appended, /không tạo agent con/);
  assert.ok(!appended.includes('Khi công việc có phần nhỏ độc lập'));

  // execute vẫn từ chối nếu bị gọi (kể cả khi tool được cấp nhầm).
  const request = { ...structuredClone({ id: 'c', workspaceId, cwd: tmpdir(), metadata }), purpose: 'interactive', tools: [] };
  const base = await hooks.get('agent.open.before')({ request: { ...request, metadata: { [workerDepthKey]: 1 } } }, { paseo: fake.paseo });
  const tool = base.tools.find(({ name }) => name === 'create_worker');
  const refused = await tool.execute(tool.input.parse({ ...workerInput, ...claudeSelection }), {
    agent: { id: 'c', workspaceId, cwd: tmpdir(), metadata }, paseo: fake.paseo, signal: new AbortController().signal,
  });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /tắt việc tạo Worker con/);
  assert.equal(fake.children.length, 2);
});

test('delegation guidance appears exactly once per worker prompt and tier 3 never gets it', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const marker = 'Khi công việc có phần nhỏ độc lập';
  const system = [worker, ...Object.values(agentProfiles).filter(({ id }) => id !== workflowMaker.id)]
    .map((profile) => workerSystemPrompt(profile));
  for (const prompt of system) assert.equal(occurrences(prompt, marker), 0);
  assert.ok(!worker.systemPrompt.includes('create_worker'));

  for (const depth of [1, 2]) {
    const { appended } = await openTools(hooks, fake, { [workerDepthKey]: depth });
    assert.equal(occurrences(appended, marker), 1, `tầng ${depth}`);
    // Prompt cuối cùng (system + hook) chỉ có một bản.
    assert.equal(occurrences(`${system[0]}\n\n${appended}`, marker), 1);
    assert.equal(occurrences(`${system[0]}\n\n${appended}`, 'Tổng hợp kết quả của Worker con'), 1);
    assert.equal(occurrences(`${system[0]}\n\n${appended}`, '| Mức | Loại việc | Gợi ý |'), 1);
  }
  const tier3 = await openTools(hooks, fake, { [workerDepthKey]: maxWorkerDepth });
  assert.equal(occurrences(`${system[0]}\n\n${tier3.appended}`, marker), 0);
  assert.ok(!/được tạo Worker|có thể dùng công cụ create_worker/.test(`${system[0]}\n\n${tier3.appended}`));
  assert.match(tier3.appended, /không tạo agent con/);
});

// --- O5: bước agent()/parallel/pipeline lỗi không được tổng hợp như thành công ---
const planCheck = { ok: true, planPath: 'plans/p/plan.md', files: ['plans/p/plan.md'], phaseCount: 1, totalLines: 40, title: 'Plan thử', reason: '' };

test('plan-redteam: every reviewer null -> status failed with step names; one reviewer null -> partial, never done', async () => {
  const workflow = await loadWorkflow(tmpdir(), { name: 'utracode:plan-redteam' });
  const respond = (reviewers) => fakePaseo({
    waitForFinish({ title }) {
      if (title === 'Kiểm tra plan') return { status: 'idle', lastMessage: JSON.stringify(planCheck) };
      return { status: 'idle', lastMessage: JSON.stringify(reviewers[title] ?? { nope: true }) };
    },
  });

  const none = (await run(respond({}), '', { workflow, args: { plan: 'plans/p' } })).value;
  assert.equal(none.status, 'failed');
  // Mỗi reviewer null có bản của agent() (tên bước) và bản của nhóm parallel[i] (quyết định A: có thể trùng, không mất).
  const names = (value) => value.failedSteps.map(({ step }) => step.replace(/ \(giai đoạn.*\)$/, '')).sort();
  assert.deepEqual(names(none), ['Red-team Assumption Destroyer', 'Red-team Security Adversary', 'parallel[0]', 'parallel[1]']);

  const some = (await run(respond({ 'Red-team Security Adversary': { findings: [] } }), '', { workflow, args: { plan: 'plans/p' } })).value;
  assert.equal(some.status, 'partial', JSON.stringify(some).slice(0, 400));
  assert.deepEqual(names(some), ['Red-team Assumption Destroyer', 'parallel[1]']);

  const clean = (await run(respond({
    'Red-team Security Adversary': { findings: [] }, 'Red-team Assumption Destroyer': { findings: [] },
  }), '', { workflow, args: { plan: 'plans/p' } })).value;
  assert.equal(clean.status, 'done');
  assert.equal(clean.failedSteps, undefined);
});

test('runner records failed parallel/pipeline steps, keeps explicit non-success statuses and non-object results', async () => {
  const fake = fakePaseo();
  const thrown = (await run(fake, `
    const out = await parallel([() => { throw new Error("boom"); }, async () => 1]);
    const piped = await pipeline([1, 2], async (n) => { if (n === 2) throw new Error("stage"); return n; });
    return { status: "done", out, piped };
  `)).value;
  assert.equal(thrown.status, 'partial');
  assert.deepEqual(thrown.failedSteps.map(({ step, reason }) => [step, reason]), [['parallel[0]', 'boom'], ['pipeline[1]', 'stage']]);
  assert.deepEqual(thrown.out, [null, 1]);

  const kept = (await run(fakePaseo(), `
    await parallel([() => { throw new Error("x"); }]);
    return { status: "needs_decision", questions: [] };
  `)).value;
  assert.equal(kept.status, 'needs_decision');
  assert.equal(kept.failedSteps.length, 1);

  assert.equal((await run(fakePaseo(), `await parallel([() => { throw new Error("x"); }]); return "text";`)).value, 'text');
  const ok = (await run(fakePaseo(), `return { status: "done", out: await parallel([async () => 1]) };`)).value;
  assert.deepEqual(ok, { status: 'done', out: [1] });
});

test('lead with a roster gets team instructions only when the child can still delegate', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-roster-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await hostLibrary(t);
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const make = (metadata, extra = {}) => execute(hooks, fake, { id: 'caller', workspaceId, cwd: directory, metadata }, 'create_worker', {
    ...workerInput, ...claudeSelection, workflow: 'utracode:triage', ...extra,
  });
  const lastPrompt = () => fake.children.at(-1).request.prompt;

  assert.ok(!(await make({})).isError);
  assert.match(lastPrompt(), /Gọi member bằng `create_worker`/);
  for (const [metadata, extra] of [[{ [workerDepthKey]: maxWorkerDepth - 1 }, {}], [{}, { allowSubWorkers: false }]]) {
    assert.ok(!(await make(metadata, extra)).isError);
    assert.ok(!lastPrompt().includes('Gọi member bằng `create_worker`'));
    assert.ok(!lastPrompt().includes('## Team'));
    assert.match(lastPrompt(), /không có công cụ tạo Worker con/);
  }
});

test('runner keeps JSON semantics, survives hostile errors, records null thunk results and the phase at step start', async () => {
  const date = (await run(fakePaseo({ waitForFinish: () => ({ status: 'idle', lastMessage: null }) }), `await agent("x", { label: "bước x", ...${workflowSelection} }); return { when: new Date("2025-01-01") };`)).value;
  assert.equal(date.when, '2025-01-01T00:00:00.000Z');
  assert.equal(date.status, 'partial');
  assert.equal(date.failedSteps[0].step, 'bước x');

  const hostile = (await run(fakePaseo(), `
    const out = await parallel([() => { throw Object.create(null); }, async () => "ok"]);
    const piped = await pipeline([1], () => { throw Object.create(null); });
    return { out, piped };
  `)).value;
  assert.deepEqual(hostile.out, [null, 'ok']);
  assert.equal(hostile.status, 'partial');
  assert.equal(hostile.failedSteps.length, 2);

  const nulls = (await run(fakePaseo(), `
    const a = await parallel([() => null, async () => 1]);
    const b = await pipeline([1], () => null);
    return { status: "done", a, b };
  `)).value;
  assert.equal(nulls.status, 'partial');
  assert.deepEqual(nulls.failedSteps.map(({ step }) => step.replace(/ \(giai đoạn.*\)$/, '')),
    ['parallel[0]', 'pipeline[0]']);

  const phased = (await run(fakePaseo({ waitForFinish: () => ({ status: 'idle', lastMessage: null }) }), `
    phase("A");
    const pending = agent("work", ${workflowSelection});
    phase("B");
    await pending;
    return { status: "done" };
  `)).value;
  assert.equal(phased.failedSteps[0].step, 'work (giai đoạn A)');

  // Thunk trả agent() null: có cả bản của agent() lẫn bản của nhóm.
  const once = (await run(fakePaseo({ waitForFinish: () => ({ status: 'idle', lastMessage: null }) }), `
    return { status: "done", out: await parallel([() => agent("p", { label: "L", ...${workflowSelection} })]) };
  `)).value;
  // Quyết định A: thunk trả null luôn tự ghi một bản, nên có thể trùng với bản của agent() nhưng không bao giờ mất.
  assert.deepEqual(once.failedSteps.map(({ step }) => step.replace(/ \(giai đoạn.*\)$/, '')), ['L', 'parallel[0]']);
});

test('runner: overlapping groups keep one record per null, toJSON undefined stays null, group phase is captured at start', async () => {
  const overlap = (await run(fakePaseo(), `
    const [a, b] = await Promise.all([
      parallel([async () => { await null; await null; return null; }]),
      pipeline([1], async () => { throw new Error("x"); }),
    ]);
    const [c, d] = await Promise.all([parallel([() => null]), parallel([() => null])]);
    return { status: "done", a, b, c, d };
  `)).value;
  assert.deepEqual(overlap.failedSteps.map(({ step }) => step.replace(/ \(giai đoạn.*\)$/, '')).sort(),
    ['parallel[0]', 'parallel[0]', 'parallel[0]', 'pipeline[0]']);

  const hidden = await run(fakePaseo(), `
    await parallel([() => null]);
    const value = { marker: 1 };
    Object.defineProperty(value, "toJSON", { value: () => undefined });
    return value;
  `);
  assert.equal(hidden.value, null);

  const phased = (await run(fakePaseo(), `
    phase("A");
    const pending = parallel([async () => { await null; await null; throw new Error("boom"); }]);
    phase("B");
    await pending;
    return { status: "done" };
  `)).value;
  assert.equal(phased.failedSteps[0].step, 'parallel[0] (giai đoạn A)');
});

test('runner: pipeline captures the item once, skips sparse holes like map, and calls thunks without a bound this', async () => {
  const value = (await run(fakePaseo(), `
    const items = [1];
    const piped = await pipeline(items, async (prev) => { items[0] = 2; return prev; }, async (prev, item) => [prev, item]);
    let calls = 0;
    const sparse = await pipeline(Array(2), async () => { calls++; return 5; });
    const strict = await parallel([function () { "use strict"; return this === undefined; }]);
    return { piped, calls, sparse: sparse.length, strict };
  `)).value;
  assert.deepEqual(value, { piped: [[1, 1]], calls: 0, sparse: 2, strict: [true] });
});

test('runner: every null of overlapping and nested groups has its own record, with no cap', async () => {
  const nulls = (await run(fakePaseo({ waitForFinish: () => ({ status: 'idle', lastMessage: null }) }), `
    const [a, b] = await Promise.all([
      parallel([async () => { await null; return agent("x", { label: "A", ...${workflowSelection} }); }, async () => 1]),
      pipeline([1, 2], async (n) => { await null; await null; return n === 1 ? null : n; }),
    ]);
    const nested = await parallel([async () => (await parallel([() => agent("y", { label: "inner", ...${workflowSelection} })]))[0]]);
    const many = await parallel(Array.from({ length: 120 }, () => () => null));
    return { status: "done", a, b, nested, many: many.length };
  `)).value;
  const steps = nulls.failedSteps.map(({ step }) => step.replace(/ \(giai đoạn.*\)$/, ''));
  const count = (name) => steps.filter((step) => step === name).length;
  // a[0] null: agent A + parallel[0]; b[0] null: pipeline[0]; nested: inner + parallel[0] trong + parallel[0] ngoài;
  // many: 120 thunk null nên 120 bản parallel[0..119], không bị cắt ở 50 (tổng 3 + 120 bản parallel[i]).
  assert.equal(count('A'), 1);
  assert.equal(count('inner'), 1);
  assert.equal(count('pipeline[0]'), 1);
  assert.equal(count('parallel[0]'), 4);
  assert.equal(steps.filter((step) => /^parallel\[\d+\]$/.test(step)).length, 3 + 120);
  assert.equal(nulls.many, 120);
  assert.equal(nulls.status, 'partial');
});

test('create_worker với workspaceId: chỉ Bot, tạo Worker ở workspace đích và đọc lớp repo ở đó', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const botRoot = await mkdtemp(join(tmpdir(), 'utracode-bot-'));
  const target = await mkdtemp(join(tmpdir(), 'utracode-target-'));
  t.after(() => Promise.all([rm(botRoot, { recursive: true, force: true }), rm(target, { recursive: true, force: true })]));
  // Agent chỉ có trong repo đích: chứng minh lớp repo đọc theo thư mục workspace đích, không theo Bot.
  await mkdir(join(target, '.utracode', 'agents', 'repo-only'), { recursive: true });
  await writeFile(join(target, '.utracode', 'agents', 'repo-only', 'AGENT.md'), (await readFile(join('.utracode', 'agents', 'explorer', 'AGENT.md'), 'utf8')).replace(/^name: .*$/m, 'name: "repo-only"'));
  const original = fake.paseo.workspaces.ref;
  fake.paseo.workspaces.ref = (id) => id === 'bot-workspace'
    ? { async refresh() { return { projectRootPath: botRoot, workspaceDirectory: botRoot }; } }
    : { ...original(id), async refresh() { return { workspaceDirectory: target, projectRootPath: target }; } };
  // Bot nhận dạng bằng danh sách ID bot.open đã ghi, không bằng metadata.
  const settingsFile = join(defaultDataDir(), 'settings.json');
  await mkdir(defaultDataDir(), { recursive: true });
  await writeFile(settingsFile, JSON.stringify({ botAgents: ['bot'] }));
  t.after(() => rm(settingsFile, { force: true }));
  const bot = fake.register({ id: 'bot', cwd: botRoot, workspaceId: 'bot-workspace', status: 'idle', metadata: { 'utracode.bot': true } });
  const input = { title: 'Việc', task: 'Làm việc.', agent: 'repo-only', workspaceId, ...codexSelection };

  const created = await execute(hooks, fake, bot.agent, 'create_worker', input);
  assert.ok(!created.isError, created.text);
  assert.equal(fake.children.length, 1);
  assert.equal(fake.children[0].request.parent, 'bot');

  const main = fake.register({ id: 'main2', cwd: botRoot, workspaceId: 'bot-workspace', status: 'idle', metadata: {} });
  assert.match((await execute(hooks, fake, main.agent, 'create_worker', input)).text, /Chỉ Bot/);
  // Agent tự gắn metadata Bot nhưng không có trong danh sách vẫn bị từ chối.
  const forged = fake.register({ id: 'forged', cwd: botRoot, workspaceId: 'bot-workspace', status: 'idle', metadata: { 'utracode.bot': true } });
  assert.match((await execute(hooks, fake, forged.agent, 'create_worker', input)).text, /Chỉ Bot/);
  const child = { ...bot.agent, id: 'nested', parentAgentId: 'bot' };
  assert.match((await execute(hooks, fake, child, 'create_worker', input)).text, /Chỉ Bot/);
  assert.match((await execute(hooks, fake, bot.agent, 'create_worker', { ...input, fork: true, agent: undefined })).text, /fork không dùng kèm workspaceId/);
  assert.equal(fake.children.length, 1);
});

// ---- Tên dòng model = bản mới nhất trên host; ID đầy đủ = ghim ----
const allEfforts = ['low', 'medium', 'high'];
const listed = (id, fields = {}) => ({ id, thinkingOptionIds: allEfforts, ...fields });
// Danh sách cố ý xáo trộn thứ tự; isDefault của codex là bản cũ như host thật.
const familyHost = {
  codex: [
    listed('gpt-6-astra'), listed('gpt-6.3-astra'), listed('gpt-6.2-astra'),
    listed('gpt-6-sol'), listed('gpt-6.1-sol', { isDefault: true }), listed('gpt-6.2-sol'),
    listed('gpt-6.4-sol', { isSelectable: false }), listed('gpt-6.1-terra'), listed('gpt-6-luna'),
  ],
  claude: [
    listed('opus[1m]'), listed('claude-opus-4-20250514'), listed('claude-opus-5-6[1m]'),
    listed('claude-opus-5-6', { isDefault: true }), listed('claude-opus-5'), listed('claude-opus-5-5'),
    listed('claude-sonnet-5-6'), listed('claude-sonnet-5-10'), listed('claude-sonnet-5[1m]'),
    listed('claude-haiku-4-5'), listed('claude-haiku-5-5'), listed('claude-fable-5-2'),
  ],
};
const reversedHost = Object.fromEntries(Object.entries(familyHost).map(([id, models]) => [id, [...models].reverse()]));

function familyFixture(t, models = familyHost) {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models });
  const main = { id: 'main', workspaceId, cwd: tmpdir(), metadata: {} };
  const call = (name, input) => execute(hooks, fake, main, name, input);
  const create = (input) => call('create_worker', { ...workerInput, ...input });
  const launched = () => fake.children.at(-1).request;
  return { hooks, fake, call, create, launched };
}

test('model tên dòng: create_worker chạy phiên bản cao nhất của dòng, so theo số và không theo thứ tự host', async (t) => {
  for (const [name, models] of [['thứ tự A', familyHost], ['thứ tự đảo', reversedHost]]) {
    await t.test(name, async (t) => {
      const { create, launched } = familyFixture(t, models);
      for (const [input, expected] of [
        [{ provider: 'codex', model: 'astra' }, 'codex/gpt-6.3-astra'],
        [{ model: 'codex/astra' }, 'codex/gpt-6.3-astra'],
        // 6.4-sol không chọn được (isSelectable=false).
        [{ provider: 'codex', model: 'sol' }, 'codex/gpt-6.2-sol'],
        // Cùng phiên bản thì bản không có [1m]; 'opus[1m]' không có phiên bản; ngày phát hành không phải phiên bản.
        [{ model: 'claude/opus' }, 'claude/claude-opus-5-6'],
        // 5-10 mới hơn 5-6.
        [{ provider: 'claude', model: 'sonnet' }, 'claude/claude-sonnet-5-10'],
      ]) {
        const result = await create({ ...input, effort: 'high' });
        assert.ok(!result.isError, result.text);
        assert.equal(launched().config.provider, expected, JSON.stringify(input));
      }
      // Tiêu đề Worker động dùng ID thật.
      assert.equal(launched().title, 'Worker động · sonnet-5-10');
    });
  }
});

test('model ID đầy đủ được giữ nguyên dù host có bản mới hơn: tool, args của workflow và AGENT.md', async (t) => {
  const library = await hostLibrary(t);
  await library.agents.save({ ...customAgent, id: 'pinned-agent', provider: 'codex', model: 'gpt-6.2-astra', effort: 'high' }, false);
  const { create, launched } = familyFixture(t);
  for (const input of [{ provider: 'codex', model: 'gpt-6.2-astra', effort: 'high' }, { agent: 'pinned-agent' }, { model: 'claude/opus[1m]', effort: 'low' }]) {
    const result = await create(input);
    assert.ok(!result.isError, result.text);
    assert.equal(launched().config.provider, input.model === 'claude/opus[1m]' ? 'claude/opus[1m]' : 'codex/gpt-6.2-astra', JSON.stringify(input));
  }

  const fake = fakePaseo({ models: familyHost });
  const result = await run(fake, `return await agent("a", { ...args, includeProvider: true });`,
    { args: { provider: 'codex', model: 'gpt-6-astra', effort: 'low' } });
  assert.equal(result.value.model, 'gpt-6-astra');
  assert.equal(fake.children[0].request.config.provider, 'codex/gpt-6-astra');
});

test('model ID đầy đủ mà host đánh dấu không chọn được thì báo lỗi, không tạo Worker', async (t) => {
  const { create, fake } = familyFixture(t);
  const result = await create({ provider: 'codex', model: 'gpt-6.4-sol', effort: 'high' });
  assert.ok(result.isError, result.text);
  assert.match(result.text, /Model "gpt-6\.4-sol" không hợp lệ/);
  assert.match(result.text, /- gpt-6\.2-sol:/);
  assert.doesNotMatch(result.text, /- gpt-6\.4-sol:/);
  assert.equal(fake.children.length, 0);
});

test('model tên dòng: agent() trong script trả ID thật; create_workflow_maker dùng bản mới nhất của mặc định', async (t) => {
  const fake = fakePaseo({ models: familyHost });
  const result = await run(fake, `
    return [
      await agent("mặc định", { includeProvider: true }),
      await agent("chọn dòng", { model: "codex/astra", effort: "low", includeProvider: true }),
    ];
  `);
  assert.deepEqual(result.value.map(({ provider, model }) => `${provider}/${model}`),
    ['claude/claude-haiku-5-5', 'codex/gpt-6.3-astra']);
  assert.deepEqual(fake.children.map(({ request }) => request.config.provider),
    ['claude/claude-haiku-5-5', 'codex/gpt-6.3-astra']);

  const { call, launched } = familyFixture(t);
  const made = await call('create_workflow_maker', { task: 'Tìm workflow.' });
  assert.ok(!made.isError, made.text);
  assert.equal(launched().config.provider, 'claude/claude-sonnet-5-10');
});

test('tên dòng không có trên host: chọn rõ thì lỗi kèm lựa chọn; là mặc định của agent thì dùng dự phòng', async (t) => {
  const { create, fake, launched } = familyFixture(t, {
    ...familyHost, claude: familyHost.claude.filter(({ id }) => !id.includes('haiku')),
  });
  const explicit = await create({ provider: 'codex', model: 'nova', effort: 'high' });
  assert.equal(explicit.isError, true);
  assert.match(explicit.text, /Model "nova" không hợp lệ/);
  assert.match(explicit.text, /- gpt-6\.3-astra: low, medium, high/);
  // isSelectable=false không phải lựa chọn hợp lệ.
  assert.doesNotMatch(explicit.text, /gpt-6\.4-sol/);
  assert.equal(fake.children.length, 0);

  const fallback = await create({ agent: 'explorer' });
  assert.ok(!fallback.isError, fallback.text);
  // Bản mới nhất cùng dòng với model isDefault của claude.
  assert.equal(launched().config.provider, 'claude/claude-opus-5-6');
  assert.match(fallback.text, /Đã dùng claude\/claude-opus-5-6 thay cho claude\/haiku vì Model "haiku" không hợp lệ/);
});

test('bản mới nhất không hỗ trợ effort mặc định: vẫn chạy với effort hợp lệ và báo; effort truyền rõ sai thì lỗi', async (t) => {
  for (const { name, haiku, effort } of [
    { name: 'model có effort khác', haiku: { thinkingOptionIds: ['high', 'max'] }, effort: 'high' },
    { name: 'model không có effort', haiku: { thinkingOptionIds: [] }, effort: undefined },
  ]) {
    await t.test(name, async (t) => {
      const models = { ...familyHost, claude: [listed('claude-haiku-4-5'), listed('claude-haiku-6', haiku)] };
      const { create, fake, launched } = familyFixture(t, models);
      const result = await create({ agent: 'explorer' });
      assert.ok(!result.isError, result.text);
      assert.equal(launched().config.provider, 'claude/claude-haiku-6');
      assert.equal(launched().config.thinkingOptionId, effort);
      assert.match(result.text, /claude\/claude-haiku-6 không hỗ trợ effort "low"/);

      const explicit = await create({ agent: 'explorer', effort: 'low' });
      assert.equal(explicit.isError, true);
      assert.match(explicit.text, /Effort "low" không hợp lệ cho model "claude-haiku-6"/);
      assert.equal(fake.children.length, 1);

      // Bước agent() của script cũng vậy, thông báo vào log run.
      const script = fakePaseo({ models });
      const value = await run(script, 'return await agent("Explore");');
      assert.equal(value.value, 'Explore');
      assert.equal(script.children[0].request.config.thinkingOptionId, effort);
      assert.match(script.notifications[0].text, /không hỗ trợ effort "low"/);
    });
  }
});

test('tự chuyển provider và chạy lại sau 429: bản mới nhất cùng dòng với model isDefault, bỏ model đang lỗi', async (t) => {
  const unavailable = fakePaseo({
    models: familyHost,
    availability: [{ provider: 'claude', available: false }, { provider: 'codex', available: true }],
  });
  await run(unavailable, 'return await agent("Explore");');
  // isDefault là gpt-6.1-sol, host có gpt-6.2-sol.
  assert.equal(unavailable.children[0].request.config.provider, 'codex/gpt-6.2-sol');

  const limited = fakePaseo({
    models: familyHost,
    waitForFinish: ({ config }) => config.provider === 'claude/claude-haiku-5-5'
      ? { status: 'error', error: 'HTTP 429' } : { status: 'idle', lastMessage: 'ok' },
  });
  await run(limited, 'return await agent("Explore");');
  assert.deepEqual(limited.children.map(({ request }) => request.config.provider),
    ['claude/claude-haiku-5-5', 'claude/claude-opus-5-6']);
  assert.match(limited.notifications[0].text, /Đã dùng claude\/claude-opus-5-6 thay cho claude\/claude-haiku-5-5 vì HTTP 429/);

  // Model đang lỗi chính là bản mới nhất của dòng isDefault: lấy bản liền trước, không lấy lại nó.
  const newest = fakePaseo({
    models: familyHost,
    waitForFinish: ({ config }) => config.provider === 'codex/gpt-6.2-sol'
      ? { status: 'error', error: 'HTTP 429' } : { status: 'idle', lastMessage: 'ok' },
  });
  await run(newest, 'return await agent("Explore", { agentType: "verifier" });');
  assert.deepEqual(newest.children.map(({ request }) => request.config.provider),
    ['codex/gpt-6.2-sol', 'codex/gpt-6.1-sol']);

  // create_worker chỉ gợi ý; gợi ý dùng ID thật.
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: familyHost });
  const { agent: main } = fake.register({ id: 'main', workspaceId, cwd: tmpdir(), status: 'idle', metadata: {} });
  const result = await execute(hooks, fake, main, 'create_worker', { ...workerInput, agent: 'verifier' });
  assert.ok(!result.isError, result.text);
  const worker = fake.agents.get(fake.children[0].id);
  setTurn(worker, null);
  worker.agent.status = 'error';
  worker.agent.lastError = 'HTTP 429 Too Many Requests';
  const summary = await until(() => messagesTo(fake, main.id, /HTTP 429/)[0], 'worker rate-limit notification');
  await until(() => worker.agent.metadata[notificationKey]?.notified, 'worker notification metadata');
  assert.match(summary.text, /Model dự phòng được đề xuất: codex\/gpt-6\.1-sol, effort medium/);
});

test('excludedModel so bằng ID thật đã resolve, kể cả khi truyền tên dòng', async () => {
  for (const [model, excludedModel] of [['opus', 'claude-opus-5-6'], ['claude-opus-5-6', 'claude/opus']]) {
    const fake = fakePaseo({ models: familyHost });
    await run(fake, `return await agent("v", args);`, {
      disabledProviders: codexOff,
      args: { provider: 'claude', model, effort: 'high', excludedProvider: 'claude', excludedModel },
    });
    assert.equal(fake.children.length, 0, model);
    assert.match(fake.notifications[0].text, /phải dùng model khác bên tạo kết quả.*"claude-opus-5-6"/, model);
  }

  // Mặc định của verifier trùng model bên tạo kết quả: chọn model khác và cảnh báo nêu ID thật.
  const fake = fakePaseo({ models: familyHost });
  await run(fake, `return await agent("v", { agentType: "verifier", excludedProvider: "codex", excludedModel: "sol" });`,
    { disabledProviders: () => ['claude'] });
  assert.equal(fake.children[0].request.config.provider, 'codex/gpt-6.1-sol');
  assert.match(fake.notifications[0].text, /bên tạo kết quả dùng gpt-6\.2-sol\)/);
});

const reviewThenVerify = `
  const review = await agent("review", { agentType: "code-reviewer", includeProvider: true });
  return await agent("verify", { agentType: "verifier", excludedProvider: review.provider, excludedModel: review.model, includeProvider: true });
`;

test('provider kia không khả dụng hoặc hết quota: verifier cùng provider vẫn loại model của bên tạo kết quả', async (t) => {
  for (const [name, options] of [
    ['không khả dụng', { availability: [{ provider: 'claude', available: false }, { provider: 'codex', available: true }] }],
    ['hết quota', { usage: [{ providerId: 'claude', status: 'available', windows: [{ usedPct: 100, remainingPct: 0 }] }] }],
  ]) {
    await t.test(name, async () => {
      const fake = fakePaseo({ models: familyHost, ...options });
      const result = await run(fake, reviewThenVerify);
      assert.deepEqual(fake.children.map(({ request }) => request.config.provider), ['codex/gpt-6.2-sol', 'codex/gpt-6.1-sol']);
      assert.equal(result.value.sameProviderVerification, true);
      assert.match(fake.notifications[0].text, /bên tạo kết quả dùng gpt-6\.2-sol\)/);
    });
  }
});

test('bản [1m] cùng phiên bản là cùng model: không dùng làm model khác cho verifier hay dự phòng sau 429', async () => {
  for (const excludedModel of ['opus', 'claude-opus-5-6[1m]']) {
    const fake = fakePaseo({ models: familyHost });
    await run(fake, `return await agent("v", { agentType: "verifier", excludedProvider: "claude", excludedModel: args.excludedModel });`,
      { disabledProviders: codexOff, args: { excludedModel } });
    assert.deepEqual(fake.children.map(({ request }) => request.config.provider), ['claude/claude-opus-5-5'], excludedModel);
  }

  const limited = fakePaseo({
    models: familyHost,
    availability: [{ provider: 'claude', available: true }, { provider: 'codex', available: false }],
    waitForFinish: ({ config }) => config.provider === 'claude/claude-opus-5-6'
      ? { status: 'error', error: 'HTTP 429' } : { status: 'idle', lastMessage: 'ok' },
  });
  await run(limited, 'return await agent("r", { agentType: "code-reviewer" });');
  assert.deepEqual(limited.children.map(({ request }) => request.config.provider),
    ['claude/claude-opus-5-6', 'claude/claude-opus-5-5']);
});

test('chọn rõ verifier là bản [1m] của model bên tạo kết quả: báo lỗi, không khởi chạy', async () => {
  const verify = `return await agent("v", { agentType: "verifier", model: args.model, effort: "high", excludedProvider: "claude", excludedModel: "claude-opus-5-6" });`;
  const same = fakePaseo({ models: familyHost });
  await run(same, verify, { disabledProviders: codexOff, args: { model: 'claude/claude-opus-5-6[1m]' } }).catch(() => {});
  assert.equal(same.children.length, 0);
  assert.match(same.notifications[0].text, /phải dùng model khác bên tạo kết quả/);

  const other = fakePaseo({ models: familyHost });
  await run(other, verify, { disabledProviders: codexOff, args: { model: 'claude/claude-opus-5-5' } });
  assert.deepEqual(other.children.map(({ request }) => request.config.provider), ['claude/claude-opus-5-5']);
});

test('model dự phòng không lấy ID không có phiên bản khi host còn ID có phiên bản, không theo thứ tự host', async (t) => {
  const claudeOnly = [{ provider: 'claude', available: true }, { provider: 'codex', available: false }];
  for (const { name, claude, launches } of [
    {
      name: 'model isDefault là alias không có phiên bản: dùng bản mới nhất của dòng đó',
      claude: [listed('claude-sonnet-5-10'), listed('opus[1m]', { isDefault: true }), listed('claude-opus-5-5'), listed('claude-opus-5-6')],
      launches: ['claude/claude-opus-5-6'],
    },
    {
      name: 'dòng isDefault chỉ có model đang lỗi: dùng bản mới nhất của dòng khác',
      claude: [listed('opus[1m]'), listed('claude-haiku-5-5', { isDefault: true }), listed('claude-sonnet-5-6'), listed('claude-sonnet-5-10')],
      launches: ['claude/claude-haiku-5-5', 'claude/claude-sonnet-5-10'],
    },
  ]) {
    for (const [order, models] of [['thứ tự A', claude], ['thứ tự đảo', [...claude].reverse()]]) {
      await t.test(`${name} (${order})`, async () => {
        const fake = fakePaseo({
          models: { claude: models }, availability: claudeOnly,
          waitForFinish: ({ config }) => config.provider === 'claude/claude-haiku-5-5'
            ? { status: 'error', error: 'HTTP 429' } : { status: 'idle', lastMessage: 'ok' },
        });
        await run(fake, 'return await agent("Explore");');
        assert.deepEqual(fake.children.map(({ request }) => request.config.provider), launches);
      });
    }
  }
});

test('model khác được chọn cho verifier không có effort thì không mang theo effort cũ', async () => {
  const fake = fakePaseo({ models: { ...familyHost, claude: [listed('claude-opus-5-6'), listed('claude-opus-5-5', { thinkingOptionIds: [] })] } });
  await run(fake, `return await agent("v", { agentType: "verifier", excludedProvider: "claude", excludedModel: "opus" });`,
    { disabledProviders: codexOff });
  assert.equal(fake.children[0].request.config.provider, 'claude/claude-opus-5-5');
  assert.equal(fake.children[0].request.config.thinkingOptionId, undefined);
});

test('mô tả tham số model của công cụ nêu tên dòng và chỉ ghim ID khi người dùng chỉ định', async (t) => {
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo();
  const opened = await hooks.get('agent.open.before')(
    { request: { id: 'main', workspaceId, cwd: tmpdir(), metadata: {}, purpose: 'interactive', tools: [] } },
    { paseo: fake.paseo },
  );
  for (const name of ['create_worker', 'create_workflow_maker']) {
    const tool = opened.tools.find((entry) => entry.name === name);
    assert.match(tool.input.shape.model.description, /tên dòng[\s\S]*ID đầy đủ[\s\S]*người dùng chỉ định/i, name);
  }
});

test('mọi mặc định đi kèm dùng tên dòng, không ghim phiên bản trong mã nguồn và .utracode/', async () => {
  const families = ['opus', 'sonnet', 'haiku', 'astra', 'sol'];
  for (const [id, profile] of Object.entries(agentProfiles)) {
    if (id !== worker.id) assert.ok(families.includes(profile.model), `${id}: ${profile.model}`);
  }
  const versioned = /(?<![a-z])(?:gpt-\d|claude-(?:opus|sonnet|haiku|fable)-\d)/;
  const root = new URL('..', import.meta.url);
  const files = ['index.server.ts', 'index.client.tsx'];
  for (const directory of ['server', 'shared', 'client', '.utracode', 'scripts']) {
    const entries = await readdir(new URL(directory + '/', root), { recursive: true, withFileTypes: true });
    files.push(...entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)));
  }
  const found = [];
  for (const file of files) {
    const text = await readFile(isAbsolute(file) ? file : new URL(file, root), 'utf8');
    for (const line of text.split('\n')) if (versioned.test(line)) found.push(`${file}: ${line.trim()}`);
  }
  assert.deepEqual(found, []);
  // Quy tắc được nêu ở bảng chọn model, mẫu agent, mẫu workflow và hướng dẫn WorkFlow Maker.
  const rule = /tên dòng[\s\S]*ID đầy đủ[\s\S]*người dùng chỉ định/i;
  assert.match(workerSelection, rule);
  assert.match(workflowMaker.systemPrompt, rule);
  assert.match(await readFile(new URL('.utracode/agents/references/agent-template.md', root), 'utf8'), rule);
  assert.match(await readFile(new URL('client/workflows-settings.tsx', root), 'utf8'), /model: "sonnet"/);
});
