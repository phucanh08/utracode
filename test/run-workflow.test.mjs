import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextImmediate, setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

import contribute from '../index.server.ts';
import { workflowMetadataKey } from '../server/workflow/agents.ts';
import { runWorkflow, sandboxFlags } from '../server/workflow/runner.ts';
import { prepareWorkflow } from '../server/workflow/source.ts';
import { agentProfiles, maxWorkerDepth, workerDepthKey } from '../shared/profiles.ts';

const callerId = 'caller';
const workspaceId = 'workspace';
const runId = randomUUID();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const notificationKey = 'utracode.notify';
const pendingKey = 'utracode.pendingMessages';

function script(body) {
  return 'export const meta = { name: "Workflow test", description: "Test fixture", phases: [] };\n' + body;
}

function fakePaseo({
  waitForFinish = ({ prompt }) => ({ status: 'idle', lastMessage: prompt }),
  refresh = () => ({ agent: { status: 'idle' } }),
  archive = () => {},
  send = () => {},
  models = {},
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
      async listModels(provider) {
        modelRequests.push(provider);
        return { models: models[provider] ?? [], error: null };
      },
    },
    workspaces: {
      ref(id) {
        assert.equal(id, workspaceId);
        return { agents: {
          async create(request) {
            const child = { request, waits: 0, refreshes: 0, retries: [], archives: 0 };
            children.push(child);
            const id = randomUUID();
            child.id = id;
            register({
              id, workspaceId, parentAgentId: request.parent,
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
        (item) => agent("first " + item),
        (previous) => agent("second " + previous));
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
    const first = await parallel(Array.from({ length: 50 }, (_, i) => () => agent("item " + i)));
    const overflow = [];
    for (let i = 0; i < 5; i++) overflow.push(await agent("overflow " + i));
    return { first, overflow };
  `);

  assert.deepEqual(result, {
    value: {
      first: Array.from({ length: 50 }, (_, i) => 'item ' + i),
      overflow: Array(5).fill(null),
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
    assert.equal(child.request.config.modeId, agentProfiles.explorer.modeId);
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
      await agent("fail", { label: "error" }),
      await agent("closed", { label: "closed" }),
      await agent("validate", { label: "schema", schema: args }),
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
    const first = await agent("charge the budget");
    const after = [budget.spent(), budget.remaining()];
    const second = await agent("over budget");
    return { before, first, after, second };
  `, { maxTokens: 7 });

  assert.deepEqual(result, {
    value: { before: [0, 7], first: 'finished', after: [7, 0], second: null },
    created: 1,
    spent: 7,
  });
  assert.equal(fake.children.length, 1);
  assert.equal(fake.children[0].archives, 1);
});

test('open hook exposes run_workflow to Main and Worker 1 but no delegation tools to workflow agents', async (t) => {
  const hooks = new Map();
  t.after(contribute({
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
  await writeFile(join(directory, scriptPath), script('return await agent(args);'));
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
    title: 'Worker test', task: 'Chạy workflow.', agent: 'explorer',
  });
  assert.ok(!created.isError, created.text);
  const [workerRequest] = fake.children;
  const workerId = workerRequest.id;
  const worker = fake.agents.get(workerId);
  worker.agent.cwd = directory;
  append(worker, 'initial-worker-turn', { type: 'assistant_message', text: 'Worker is waiting' });

  const scriptPath = 'worker-test.workflow.js';
  await writeFile(join(directory, scriptPath), script('return agent("probe", { model: "codex/gpt-6.2-sol" });'));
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
  assert.equal(child.request.config.modeId, agentProfiles.verifier.modeId);
  assert.match(child.request.config.systemPrompt, /Không dùng các công cụ tương đương với: Write, Edit/);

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
  const delegated = { title: 'Lead', task: 'Điều phối team.', agent: 'explorer' };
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
const workerModels = {
  codex: [
    { id: 'gpt-6.2-sol', thinkingOptionIds: ['low', 'medium', 'high'] },
    { id: 'gpt-6.2-astra', thinkingOptionIds: ['medium', 'high'] },
  ],
  claude: [
    { id: 'claude-sonnet-5-5', thinkingOptionIds: ['low', 'medium', 'high'] },
  ],
};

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

test('create_worker keeps the dedicated agent profile when the workflow declares agent frontmatter', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-dedicated-agent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { hooks } = pluginHooks(t);
  const fake = fakePaseo({ models: workerModels });
  const main = { id: 'main', workspaceId, cwd: directory, metadata: {} };
  await writeFile(join(directory, 'review.md'), '---\nagent: code-reviewer\n---\nReview the changes.\n');
  const override = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'low' };
  for (const selection of [{}, { agent: 'code-reviewer' }]) {
    const result = await execute(hooks, fake, main, 'create_worker', {
      ...workerInput, ...override, ...selection, workflow: 'review.md',
    });
    assert.ok(!result.isError, result.text);
    const { config } = fake.children.at(-1).request;
    const profile = agentProfiles['code-reviewer'];
    assert.equal(config.provider, profile.provider + '/' + profile.model);
    assert.equal(config.thinkingOptionId, profile.thinkingOptionId);
    assert.equal(config.modeId, profile.modeId);
  }
  assert.equal(fake.children.length, 2);
  assert.deepEqual(fake.modelRequests, []);
});

test('installProfiles removes both legacy Worker IDs while preserving custom profiles', async () => {
  // The client bundle resolves extensionless imports. Match that behavior for the Node test.
  const clientModule = new URL('../client/profiles.ts', import.meta.url).href;
  const resolver = registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(
        context.parentURL === clientModule && specifier === '../shared/profiles' ? specifier + '.ts' : specifier,
        context,
      );
    },
  });
  let installProfiles;
  try {
    ({ installProfiles } = await import(clientModule));
  } finally {
    resolver.deregister();
  }

  const custom = { id: 'custom-profile', name: 'Custom', provider: 'codex', model: 'gpt-6.2-sol' };
  let agentProfiles = [
    { ...custom, id: 'worker' },
    { ...custom, id: 'utracode-worker' },
    custom,
  ];
  const patches = [];
  const config = {
    async get() {
      return { config: { agentProfiles } };
    },
    async patch(patch) {
      patches.push(patch);
      agentProfiles = patch.agentProfiles;
    },
  };
  await installProfiles(config);
  assert.deepEqual(agentProfiles.filter(({ id }) => id === 'worker' || id === 'utracode-worker'), []);
  assert.deepEqual(agentProfiles.find(({ id }) => id === custom.id), custom);
  assert.ok(agentProfiles.some(({ id }) => id === 'explorer'));
  await installProfiles(config);
  assert.equal(patches.length, 1);
});
