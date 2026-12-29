import './isolate-home.mjs';

// Codex ghi giờ theo múi giờ của máy.
process.env.TZ = 'Asia/Saigon';

import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import contribute from '../index.server.ts';
import { classifyFailure } from '../server/auto-resume/classify.ts';
import { createAutoResume, resumeMessageId, resumeText } from '../server/auto-resume/index.ts';
import { createCliSchedules } from '../server/auto-resume/schedules.ts';
import { defaultDataDir } from '../server/library/files.ts';
import { createSettings } from '../server/library/settings.ts';
import { isModelLimitError } from '../server/worker-model.ts';
import { workerDepthKey } from '../shared/profiles.ts';

const minute = 60_000;
const hour = 60 * minute;
// 21:00 ngày 10/12/2026 ở Asia/Saigon.
const start = Date.parse('2026-12-10T14:00:00Z');
const claudeLimit = "You've hit your 5-hour limit · resets 11:10pm (Asia/Saigon)";
const claudeReset = Date.parse('2026-12-10T16:10:00Z');
const codexLimit = (when) => `You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${when}.`;
const overloaded = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
const unknownLimit = "You've hit your session limit";

const classify = (message, now = start) => classifyFailure({ message }, now);
const limit = (resetsAt) => ({ kind: 'limit', resetsAt: resetsAt && new Date(resetsAt).toISOString() });

test('phân loại: giới hạn của gói và giờ mở lại', () => {
  const cases = [
    [claudeLimit, '2026-12-10T16:10:00Z'],
    [codexLimit('Dec 11th, 2026 3:56 PM'), '2026-12-11T08:56:00Z'],
    // 2:10 PM hôm nay đã qua nên là ngày mai.
    [codexLimit('2:10 PM'), '2026-12-11T07:10:00Z'],
    [`Internal error: ${codexLimit('Dec 11th, 2026 3:56 PM')}`, '2026-12-11T08:56:00Z'],
    [`Internal error: ${codexLimit('11:30 PM')}`, '2026-12-10T16:30:00Z'],
    ['Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h9m28s.', start + hour + 9 * minute + 28_000],
    // Tuần: có ngày, không có năm. Qua nửa đêm, múi giờ khác máy.
    ["You've hit your weekly limit · resets Dec 14, 3pm (Asia/Saigon)", '2026-12-14T08:00:00Z'],
    ["You've hit your weekly limit · resets Jan 2, 3pm (America/New_York)", '2027-01-02T20:00:00Z'],
    ["You've hit your session limit · resets 1am (Asia/Saigon)", '2026-12-10T18:00:00Z'],
    ["You've hit your Opus limit · resets 10:30am (America/New_York)", '2026-12-10T15:30:00Z'],
    ["You've hit your monthly spend limit · your weekly limit resets 11pm (Asia/Saigon)", '2026-12-10T16:00:00Z'],
    // Vừa qua vài phút là lần mở lại vừa xong, không phải ngày mai.
    ["You've hit your 5-hour limit · resets 8:55pm (Asia/Saigon)", '2026-12-10T13:55:00Z'],
    ["You've hit your Sonnet limit", null],
    ["You've hit your usage limit · resets soon (Nowhere/Land)", null],
    ["You've hit your usage limit · resets 3pm (Nowhere/Land)", null],
  ];
  for (const [message, resetsAt] of cases) assert.deepEqual(classify(message), limit(resetsAt), message);
});

test('phân loại: lỗi tạm thời và lỗi không tự chạy tiếp', () => {
  for (const message of [
    'There was a network issue connecting to the server, please try again.',
    overloaded, 'API Error: 500 Internal server error', 'API Error: 408 Request timeout', 'API Error: 429 rate_limit_error',
    'Repeated 529 Overloaded errors', 'Server is temporarily limiting requests (not your usage limit)',
    'API Error: 429 Server is temporarily limiting requests (not your usage limit)',
    'unexpected status 503 Service Unavailable', 'stream disconnected before completion', 'API Error: Connection error.',
    'fetch failed: ECONNRESET', 'getaddrinfo ENOTFOUND api.anthropic.com', 'Request timed out', "You've hit your rate limit",
  ]) assert.deepEqual(classify(message), { kind: 'transient' }, message);
  assert.deepEqual(classifyFailure({ message: 'Provider run failed', code: '503' }, start), { kind: 'transient' });

  for (const message of [
    '', 'Internal error: No API key found. Set the Z_AI_API_KEY environment variable, or add it to the config file.', 'Provider connection closed',
    'API Error: 401 Invalid API key · Please run /login', 'API Error: 400 {"type":"invalid_request_error"}', 'API Error: 403 Forbidden',
    'API Error: 404 model not found', 'API Error: Request was aborted.', "You've hit your monthly spend limit",
    'Credit balance is too low', 'API Error: 429 You exceeded your current quota, please check your plan and billing details.',
    'Prompt is too long', 'Unexpected end of JSON input',
  ]) assert.equal(classify(message), null, message);
});

test('isModelLimitError nhận câu limit của Claude, giữ các câu không liên quan ở ngoài', () => {
  for (const message of [claudeLimit, codexLimit('2:10 PM'), "You've hit your weekly limit · resets Dec 14, 3pm (Asia/Saigon)", "You've hit your Opus limit", "You've hit your monthly spend limit"]) {
    assert.equal(isModelLimitError(message), true, message);
  }
  for (const message of ['API Error: 401 Invalid API key', 'There was a network issue connecting to the server, please try again.', undefined]) {
    assert.equal(isModelLimitError(message), false, message);
  }
});

// Daemon giả giữ những hành vi mà tính năng dựa vào: hàng đợi và khử trùng theo messageId, unarchive khi nhận tin,
// dòng [System Error] không có turnId, heartbeat và tin Worker hiện thành tool_call.
function fakeDaemon(clock) {
  const agents = new Map();
  const sends = [];
  const listeners = new Set();
  const state = { usage: [], reruns: [], schedules: new Map(), archives: [], offline: false, refuseStart: false };
  let turns = 0;

  const add = (id, fields = {}) => {
    const agent = {
      id, title: `Agent ${id}`, provider: 'claude', cwd: '/repo', workspaceId: 'ws', status: 'idle', labels: {}, metadata: {},
      pendingPermissions: [], activeTurn: null, archivedAt: null, background: false, ...fields,
    };
    agents.set(id, { agent, entries: [], queued: [], delivered: new Set() });
    return id;
  };
  const push = (entry, item, turnId) => entry.entries.push({ item, turnId, timestamp: new Date(clock.now).toISOString() });
  const emit = (name, id, payload) => {
    const { agent } = agents.get(id);
    const { workspaceId, provider, cwd, title, background, metadata } = agent;
    const event = { agent: { id, workspaceId, parentAgentId: agent.labels['paseo.parent-agent-id'] ?? null, provider, cwd, title, background, metadata }, ...payload };
    for (const listener of listeners) listener(name, structuredClone(event));
  };
  const inputs = {
    person: () => ({ type: 'user_message', text: 'làm giúp việc này', messageId: `m${turns}` }),
    heartbeat: () => ({ type: 'tool_call', callId: 'paseo-system:1', name: 'heartbeat', status: 'completed' }),
    worker: () => ({ type: 'tool_call', callId: 'paseo-agent-message:1', name: 'agent_message', status: 'completed' }),
  };
  function begin(id, item) {
    const entry = agents.get(id);
    const turnId = `t${++turns}`;
    Object.assign(entry.agent, { status: 'running', activeTurn: { turnId }, archivedAt: null });
    push(entry, item, turnId);
    return turnId;
  }
  function dispatch(id) {
    const entry = agents.get(id);
    if (entry.agent.activeTurn || state.refuseStart) return;
    const message = entry.queued.shift();
    if (!message) return;
    entry.delivered.add(message.messageId);
    begin(id, { type: 'user_message', text: message.text, messageId: message.messageId });
  }
  function end(id, outcome, items = []) {
    const entry = agents.get(id);
    const { turnId } = entry.agent.activeTurn;
    for (const item of items) push(entry, item, turnId);
    const failed = outcome.kind === 'failed';
    if (failed) push(entry, { type: 'assistant_message', text: `[System Error] ${outcome.error.message}` });
    Object.assign(entry.agent, { status: failed ? 'error' : 'idle', activeTurn: null, lastError: failed ? outcome.error.message : undefined });
    emit('turn', id, { turnId, outcome });
    if (entry.agent.labels['paseo.schedule-id'] && entry.agent.daemonArchives) {
      entry.agent.daemonArchives = false;
      archive(id);
    }
    dispatch(id);
  }
  function archive(id) {
    agents.get(id).agent.archivedAt = new Date(clock.now).toISOString();
    emit('archive', id, { archivedAt: agents.get(id).agent.archivedAt });
  }

  const paseo = {
    providers: { async listUsage() { return { providers: state.usage }; }, async listModels() { return { models: [] }; } },
    agents: {
      async list() { return { entries: [...agents.values()].map(({ agent }) => ({ agent })), pageInfo: {} }; },
      ref(id) {
        const found = () => {
          if (state.offline) throw new Error('daemon offline');
          if (!agents.has(id)) throw new Error(`Agent not found: ${id}`);
          return agents.get(id);
        };
        return {
          id,
          async refresh() { return { agent: structuredClone(found().agent) }; },
          async setMetadata() {},
          async archive() { state.archives.push(id); found(); archive(id); },
          queue: { async withdraw(messageId) { const entry = found(); entry.queued = entry.queued.filter((message) => message.messageId !== messageId); } },
          timeline: { async refetch() { const entry = found(); return { agent: structuredClone(entry.agent), entries: structuredClone(entry.entries), error: null, hasOlder: false }; } },
          async send(text, { messageId, activeTurnBehavior }) {
            const entry = found();
            assert.equal(activeTurnBehavior, 'queue');
            sends.push({ id, text, messageId, at: clock.now });
            if (entry.delivered.has(messageId) || entry.queued.some((message) => message.messageId === messageId)) return;
            entry.queued.push({ text, messageId });
            dispatch(id);
          },
        };
      },
    },
  };
  return {
    paseo, agents, sends, state, add, archive, listen: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    get: (id) => agents.get(id).agent,
    userTurns: (id) => agents.get(id).entries.filter(({ item }) => item.type === 'user_message').length,
    begin: (id, input = 'person') => begin(id, inputs[input]()),
    fail: (id, message, items) => end(id, { kind: 'failed', error: { message } }, items),
    complete: (id, items = [{ type: 'assistant_message', text: 'Xong.' }]) => end(id, { kind: 'completed' }, items),
    cancel: (id) => end(id, { kind: 'canceled', reason: 'user' }),
  };
}

async function setup(t) {
  const dataDir = join(await mkdtemp(join(tmpdir(), 'utracode-resume-')), 'data');
  t.after(() => rm(join(dataDir, '..'), { recursive: true, force: true }));
  const clock = { now: start, timers: new Set() };
  const daemon = fakeDaemon(clock);
  const settings = createSettings(dataDir);
  const missing = new Set();
  let engine;
  let unlisten = () => {};

  const harness = {
    ...daemon, clock, settings, missing, dataDir,
    start({ connected = true } = {}) {
      engine = createAutoResume({
        dataDir, settings, now: () => clock.now,
        isExcluded: (metadata) => metadata['utracode.workflowMaker'] === true,
        directoryExists: async (path) => !missing.has(path),
        schedules: {
          async inspect(id) { return daemon.state.schedules.get(id) ?? null; },
          async runOnce(id) {
            daemon.state.reruns.push(id);
            if (daemon.state.rerunError) throw new Error(daemon.state.rerunError);
            daemon.state.schedules.get(id).runs.push({ startedAt: new Date(clock.now).toISOString() });
          },
        },
        setTimer(ms, callback) {
          const timer = { at: clock.now + ms, callback };
          clock.timers.add(timer);
          return () => clock.timers.delete(timer);
        },
      });
      const current = engine;
      unlisten = daemon.listen((name, event) => name === 'turn' ? current.turnEnded(event) : current.archived(event));
      if (connected) engine.wake(daemon.paseo);
      return harness.settle();
    },
    stop() { unlisten(); engine.close(); },
    async restart() { harness.stop(); await harness.start(); },
    engine: () => engine,
    async settle() { for (let i = 0; i < 3; i++) await engine.settled(); },
    async advance(ms) {
      const target = clock.now + ms;
      await harness.settle();
      for (;;) {
        const next = [...clock.timers].filter(({ at }) => at <= target).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        clock.timers.delete(next);
        clock.now = Math.max(clock.now, next.at);
        next.callback();
        await harness.settle();
      }
      clock.now = target;
    },
    waits: async () => { await harness.settle(); return (await engine.status()).waits; },
    stored: async () => JSON.parse(await readFile(join(dataDir, 'auto-resume.json'), 'utf8')),
    async failNew(id, message, items, input) { daemon.begin(id, input); daemon.fail(id, message, items); await harness.settle(); },
  };
  t.after(() => harness.stop());
  await harness.start();
  return harness;
}

const toolCall = { type: 'tool_call', callId: 'call-1', name: 'Bash', status: 'completed' };
const usage = (windows, providerId = 'claude') => [{ providerId, status: 'available', windows }];

test('limit 5 giờ: nhắn làm tiếp một phút sau giờ mở lại, xong thì hết chờ', async (t) => {
  const h = await setup(t);
  h.add('main');
  await h.failNew('main', claudeLimit);
  const [wait] = await h.waits();
  assert.deepEqual([wait.agentId, wait.title, wait.kind, wait.phase, wait.error], ['main', 'Agent main', 'limit', 'waiting', claudeLimit]);
  assert.equal(Date.parse(wait.resumeAt), claudeReset + minute);
  await h.advance(claudeReset + minute - start - 1);
  assert.equal(h.sends.length, 0);
  await h.advance(1);
  assert.equal(h.sends.length, 1);
  assert.match(h.sends[0].text, /^\[UtraCode\] .*hết giới hạn sử dụng/);
  for (const part of ['Kiểm tra trạng thái hiện tại trước', 'send_agent_prompt', 'resumeFromRunId', 'Tin cuối của người dùng', 'Không còn việc']) assert.ok(h.sends[0].text.includes(part), part);
  assert.match(h.sends[0].messageId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal((await h.waits())[0].phase, 'sent');
  // Lượt dài hơn mọi lần đối chiếu không bị nhắn lại.
  await h.advance(2 * hour);
  h.complete('main');
  assert.deepEqual(await h.waits(), []);
  assert.deepEqual(await h.stored(), []);
  await h.advance(48 * hour);
  assert.equal(h.sends.length, 1);
});

test('limit tuần của Codex, và limit 5 giờ khi cửa sổ tuần cũng cạn', async (t) => {
  const h = await setup(t);
  h.add('codex', { provider: 'codex' });
  await h.failNew('codex', codexLimit('Dec 14th, 2026 3:56 PM'));
  h.add('claude');
  await h.failNew('claude', claudeLimit);
  const weekly = start + 3 * 24 * hour;
  h.state.usage = usage([{ id: 'five_hour', usedPct: 2 }, { id: 'weekly', usedPct: 100, resetsAt: new Date(weekly).toISOString() }]);
  await h.advance(3 * hour);
  assert.equal(h.sends.length, 0, 'cửa sổ tuần còn cạn thì không gửi');
  const claude = (await h.waits()).find(({ agentId }) => agentId === 'claude');
  assert.equal(Date.parse(claude.resumeAt), weekly + minute);
  assert.equal((await h.stored()).find(({ agentId }) => agentId === 'claude').attempts, 0, 'chờ thêm không tính lần');
  await h.advance(weekly + minute - h.clock.now);
  assert.deepEqual(h.sends.map(({ id }) => id), ['claude']);
  await h.advance(5 * 24 * hour);
  assert.deepEqual(h.sends.map(({ id }) => id), ['claude', 'codex']);
  assert.equal(h.sends[1].at, Date.parse('2026-12-14T08:57:00Z'));
});

test('câu limit không có giờ: lấy cửa sổ chung đã cạn; cửa sổ riêng model không chặn', async (t) => {
  const h = await setup(t);
  h.add('a');
  h.state.usage = usage([{ id: 'five_hour', usedPct: 100, resetsAt: new Date(start + 2 * hour).toISOString() }, { id: 'weekly_model_fable', usedPct: 100, resetsAt: new Date(start + 90 * hour).toISOString() }]);
  await h.failNew('a', unknownLimit);
  assert.equal(Date.parse((await h.waits())[0].resumeAt), start + 2 * hour + minute);
  await h.advance(2 * hour + minute);
  assert.equal(h.sends.length, 1);
});

test('đổi provider trong lúc chờ thì xét usage của provider mới', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', claudeLimit);
  h.state.usage = usage([{ id: 'weekly', usedPct: 100, resetsAt: new Date(start + 90 * hour).toISOString() }]);
  h.get('a').provider = 'codex';
  await h.advance(3 * hour);
  assert.equal(h.sends.length, 1);
});

test('limit không rõ giờ: thử sau 30 phút, gấp đôi tới 24 giờ, dừng sau 12 lần', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', unknownLimit);
  const gaps = [];
  let last = start;
  for (let i = 0; i < 12; i++) {
    await h.advance(24 * hour);
    assert.equal(h.sends.length, i + 1);
    gaps.push((h.sends[i].at - last) / hour);
    h.fail('a', unknownLimit);
    last = h.clock.now;
    await h.settle();
  }
  assert.deepEqual(gaps, [0.5, 1, 2, 4, 8, 16, 24, 24, 24, 24, 24, 24]);
  assert.equal(new Set(h.sends.map(({ messageId }) => messageId)).size, 12, 'mỗi vòng một ID tin');
  assert.deepEqual(await h.waits(), []);
});

test('lỗi tạm thời: 1, 3, 10, 30 phút rồi mỗi giờ; dừng sau 12 lần', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded);
  const gaps = [];
  for (let i = 0; i < 12; i++) {
    const from = h.clock.now;
    while (h.sends.length === i) await h.advance(minute);
    gaps.push((h.sends[i].at - from) / minute);
    h.fail('a', 'There was a network issue connecting to the server, please try again.');
    await h.settle();
  }
  assert.match(h.sends[0].text, /API hoặc mạng lỗi tạm thời/);
  assert.deepEqual(gaps, [1, 3, 10, 30, 60, 60, 60, 60, 60, 60, 60, 60]);
  assert.deepEqual(await h.waits(), []);
  await h.advance(48 * hour);
  assert.equal(h.sends.length, 12);
});

test('có tiến triển thì đếm lại từ 0; dòng lỗi, heartbeat và tin Worker không phải tiến triển', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded);
  const attempts = async () => (await h.stored())[0].attempts;
  const next = async (items, lasts = 10 * minute) => {
    const count = h.sends.length;
    while (h.sends.length === count) await h.advance(minute);
    await h.advance(lasts);
    h.fail('a', overloaded, items);
    await h.settle();
  };
  await next([{ type: 'assistant_message', text: overloaded }]);
  assert.equal(await attempts(), 1);
  await next([{ type: 'assistant_message', text: 'API Error: 500 x' }, { type: 'tool_call', callId: 'paseo-agent-message:9', name: 'agent_message' }, { type: 'reasoning', text: 'nghĩ' }]);
  assert.equal(await attempts(), 2);
  await next([toolCall]);
  assert.equal(await attempts(), 0);
  await next();
  assert.equal(await attempts(), 1);
  await next([{ type: 'assistant_message', text: 'Đã sửa xong phần timeout.' }]);
  assert.equal(await attempts(), 0);
});

test('API lỗi ngay sau vài tool call: vẫn giãn dần và dừng sau 12 lần, không gọi lại mỗi phút', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded, [toolCall]);
  const gaps = [];
  for (let i = 0; i < 12; i++) {
    const from = h.clock.now;
    while (h.sends.length === i) await h.advance(minute);
    gaps.push((h.sends[i].at - from) / minute);
    h.fail('a', overloaded, [toolCall]);
    await h.settle();
  }
  assert.deepEqual(gaps, [1, 3, 10, 30, 60, 60, 60, 60, 60, 60, 60, 60]);
  assert.deepEqual(await h.waits(), []);
});

test('người dùng nhắn và lượt chạy xong, hoặc bấm dừng, thì hết chờ', async (t) => {
  const h = await setup(t);
  for (const id of ['done', 'stopped']) {
    h.add(id);
    await h.failNew(id, claudeLimit);
  }
  h.begin('done');
  h.complete('done');
  h.begin('stopped');
  h.cancel('stopped');
  assert.deepEqual(await h.waits(), []);
  await h.advance(24 * hour);
  assert.equal(h.sends.length, 0);
});

test('lượt lỗi vì lý do không xử lý được thì hết chờ', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', 'API Error: 401 Invalid API key · Please run /login');
  assert.deepEqual(await h.waits(), []);
  await h.failNew('a', claudeLimit);
  assert.equal((await h.waits()).length, 1);
  await h.failNew('a', 'Provider connection closed');
  assert.deepEqual(await h.waits(), []);
});

test('heartbeat dính lại limit không tạo bản ghi thứ hai, không đẩy giờ; chạy được thì việc dở vẫn chờ', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', unknownLimit);
  const [before] = await h.waits();
  await h.advance(20 * minute);
  await h.failNew('a', unknownLimit, [], 'heartbeat');
  await h.failNew('a', overloaded, [], 'heartbeat');
  assert.deepEqual(await h.waits(), [before]);
  // Giờ mở lại mới biết thì cập nhật.
  await h.failNew('a', claudeLimit, [], 'heartbeat');
  const waits = await h.waits();
  assert.equal(waits.length, 1);
  assert.equal(waits[0].id, before.id);
  assert.equal(Date.parse(waits[0].resumeAt), claudeReset + minute);
  for (const input of ['heartbeat', 'worker']) {
    h.begin('a', input);
    h.complete('a');
  }
  assert.equal((await h.waits()).length, 1);
  await h.advance(3 * hour);
  assert.equal(h.sends.length, 1);
});

test('heartbeat mở đầu bằng limit (chưa có việc dở) cũng được chạy tiếp', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', claudeLimit, [], 'heartbeat');
  await h.advance(3 * hour);
  assert.equal(h.sends.length, 1);
});

test('chỉ Main và Bot: bỏ Worker, agent con, agent nền, WorkFlow Maker và agent không có workspace', async (t) => {
  const h = await setup(t);
  h.add('worker', { metadata: { [workerDepthKey]: 1 } });
  h.add('child', { labels: { 'paseo.parent-agent-id': 'main' } });
  h.add('background', { background: true });
  h.add('maker', { metadata: { 'utracode.workflowMaker': true } });
  h.add('homeless', { workspaceId: null });
  h.add('bot', { metadata: { 'utracode.bot': true }, cwd: '/data/bot', workspaceId: 'bot-ws' });
  for (const id of ['worker', 'child', 'background', 'maker', 'homeless', 'bot']) await h.failNew(id, claudeLimit);
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['bot']);
  await h.advance(3 * hour);
  assert.deepEqual(h.sends.map(({ id }) => id), ['bot']);
});

test('không gửi khi agent đang chạy hoặc chờ quyền; nhiều agent đến hạn thì cách nhau 10 giây', async (t) => {
  const h = await setup(t);
  for (const id of ['a', 'b', 'c', 'busy', 'permission']) {
    h.add(id);
    await h.failNew(id, claudeLimit);
  }
  h.begin('busy');
  h.get('permission').pendingPermissions = [{ id: 'p' }];
  await h.advance(claudeReset + 2 * minute - start);
  assert.deepEqual(h.sends.map(({ id }) => id), ['a', 'b', 'c']);
  assert.deepEqual(h.sends.map(({ at }) => (at - h.sends[0].at) / 1000), [0, 10, 20]);
  h.get('permission').pendingPermissions = [];
  await h.advance(2 * minute);
  assert.deepEqual(h.sends.map(({ id }) => id), ['a', 'b', 'c', 'permission']);
});

test('restart khi đang chờ; quá hạn lúc plugin tắt thì chạy ngay khi có PaseoApi', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', claudeLimit);
  await h.restart();
  assert.equal((await h.waits()).length, 1);
  await h.advance(hour);
  assert.equal(h.sends.length, 0);
  h.stop();
  h.clock.now += 10 * hour;
  await h.start({ connected: false });
  await h.advance(hour);
  assert.equal(h.sends.length, 0, 'chưa có PaseoApi');
  h.engine().wake(h.paseo);
  await h.advance(0);
  assert.equal(h.sends.length, 1);
});

test('restart: người dùng đã có câu trả lời lúc plugin tắt thì không nhắn nữa; heartbeat thì vẫn nhắn', async (t) => {
  const h = await setup(t);
  for (const input of ['person', 'heartbeat']) {
    h.add(input);
    await h.failNew(input, claudeLimit);
  }
  h.stop();
  h.clock.now += 5 * hour;
  for (const input of ['person', 'heartbeat']) {
    h.begin(input, input);
    h.complete(input);
  }
  await h.start();
  await h.advance(hour);
  assert.deepEqual(h.sends.map(({ id }) => id), ['heartbeat']);
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['heartbeat']);
});

test('provider ghi lại tin tiếp tục với ID khác: lượt xong vẫn hết chờ, không nhắn lặp', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded);
  await h.advance(minute);
  h.agents.get('a').entries.at(-1).item.messageId = 'provider-uuid';
  h.complete('a');
  assert.deepEqual(await h.waits(), []);
  await h.advance(hour);
  assert.equal(h.sends.length, 1);
});

test('restart khi đã gửi: đang chạy thì đợi, chưa tới thì gửi lại cùng ID, không có lượt thứ hai', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded);
  await h.advance(minute);
  assert.equal(h.userTurns('a'), 2);
  // Plugin reload, lượt vẫn chạy trong daemon.
  await h.restart();
  await h.advance(hour);
  assert.equal((await h.waits())[0].phase, 'sent');
  assert.equal(h.sends.length, 1);
  h.complete('a');
  assert.deepEqual(await h.waits(), []);

  // Plugin chết sau khi lưu nhưng trước khi gửi.
  h.add('b');
  await h.failNew('b', overloaded);
  const [waiting] = await h.stored();
  h.stop();
  await writeFile(join(h.dataDir, 'auto-resume.json'), JSON.stringify([{ ...waiting, phase: 'sent', sentAt: new Date(h.clock.now).toISOString() }]));
  await h.start();
  await h.advance(0);
  assert.equal(h.sends.at(-1).messageId, resumeMessageId(waiting));
  assert.equal(h.userTurns('b'), 2);
  await h.restart();
  await h.advance(10 * minute);
  assert.equal(h.userTurns('b'), 2);
});

test('restart khi đã gửi và lượt kết thúc lúc plugin tắt: đọc kết quả từ daemon', async (t) => {
  const h = await setup(t);
  for (const id of ['ok', 'again']) {
    h.add(id);
    await h.failNew(id, overloaded);
  }
  await h.advance(2 * minute);
  assert.equal(h.sends.length, 2);
  h.stop();
  h.complete('ok');
  h.fail('again', claudeLimit);
  await h.start();
  await h.advance(0);
  const waits = await h.waits();
  assert.deepEqual(waits.map(({ agentId, kind, phase }) => [agentId, kind, phase]), [['again', 'limit', 'waiting']]);
  assert.equal((await h.stored())[0].attempts, 1);
  assert.equal(h.sends.length, 2);
});

test('tin bị daemon từ chối: rút lại và thử vòng sau, không nhắn hai lần', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded);
  h.state.refuseStart = true;
  await h.advance(6 * minute);
  const [wait] = await h.stored();
  assert.deepEqual([wait.phase, wait.round, wait.attempts], ['waiting', 1, 1]);
  assert.equal(h.agents.get('a').queued.length, 0);
  h.state.refuseStart = false;
  await h.advance(10 * minute);
  assert.equal(h.userTurns('a'), 2);
});

test('daemon không trả lời thì giữ bản ghi và thử lại; agent bị xoá thì bỏ', async (t) => {
  const h = await setup(t);
  t.mock.method(console, 'error', () => {});
  h.add('a');
  h.add('gone');
  await h.failNew('a', overloaded);
  await h.failNew('gone', overloaded);
  h.agents.delete('gone');
  h.state.offline = true;
  await h.advance(10 * minute);
  assert.equal(h.sends.length, 0);
  assert.equal((await h.waits()).length, 2);
  h.state.offline = false;
  await h.advance(2 * minute);
  assert.deepEqual(h.sends.map(({ id }) => id), ['a']);
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['a']);
});

test('người dùng archive thì hết chờ, kể cả archive lúc plugin tắt', async (t) => {
  const h = await setup(t);
  for (const id of ['live', 'offline']) {
    h.add(id);
    await h.failNew(id, claudeLimit);
  }
  h.archive('live');
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['offline']);
  h.stop();
  h.archive('offline');
  await h.start();
  await h.advance(3 * hour);
  assert.equal(h.sends.length, 0);
  assert.deepEqual(await h.waits(), []);
});

const scheduled = (h, id, fields = {}) => h.add(id, { labels: { 'paseo.schedule-id': 's1', 'paseo.schedule-run': id }, daemonArchives: true, cwd: `/wt/${id}`, ...fields });

test('schedule tạo agent mới: daemon archive không phải người dùng; chạy tiếp xong thì archive lại', async (t) => {
  const h = await setup(t);
  scheduled(h, 'run1');
  await h.failNew('run1', claudeLimit);
  assert.ok(h.get('run1').archivedAt);
  assert.equal((await h.waits()).length, 1);
  await h.advance(claudeReset + minute - start);
  assert.equal(h.sends.length, 1);
  assert.equal(h.get('run1').archivedAt, null);
  // Dính lỗi lần nữa vẫn nhớ là plugin đã mở archive.
  h.fail('run1', overloaded, [toolCall]);
  await h.advance(2 * minute);
  assert.equal(h.sends.length, 2);
  assert.deepEqual(h.state.archives, []);
  h.complete('run1');
  assert.deepEqual(await h.waits(), []);
  assert.deepEqual(h.state.archives, ['run1']);
  assert.deepEqual(h.state.reruns, []);
});

test('schedule: người dùng archive agent đã được mở lại, hoặc archive muộn, thì hết chờ', async (t) => {
  const h = await setup(t);
  scheduled(h, 'run1');
  await h.failNew('run1', overloaded);
  await h.advance(minute);
  h.fail('run1', overloaded);
  await h.settle();
  h.archive('run1');
  assert.deepEqual(await h.waits(), []);
  // archiveOnFinish: false nên daemon không archive.
  scheduled(h, 'run2', { daemonArchives: false });
  await h.failNew('run2', claudeLimit);
  await h.advance(hour);
  h.archive('run2');
  assert.deepEqual(await h.waits(), []);
});

test('schedule mất worktree: run-once một lần dù nhiều run cùng lỗi, run mới xong thì hết chờ', async (t) => {
  const h = await setup(t);
  h.state.schedules.set('s1', { status: 'active', runs: [] });
  for (const id of ['run1', 'run2', 'run3']) {
    scheduled(h, id);
    h.missing.add(`/wt/${id}`);
    await h.failNew(id, claudeLimit);
    await h.advance(10 * minute);
  }
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['run3']);
  await h.advance(3 * hour);
  assert.deepEqual(h.state.reruns, ['s1']);
  assert.equal(h.sends.length, 0);
  // Restart sau khi đã chạy lại không chạy thêm.
  await h.restart();
  await h.advance(hour);
  assert.deepEqual(h.state.reruns, ['s1']);
  // Run mới lại dính limit: một bản ghi, số lần thử tính tiếp.
  scheduled(h, 'run4');
  h.missing.add('/wt/run4');
  await h.failNew('run4', unknownLimit);
  const stored = await h.stored();
  assert.deepEqual(stored.map(({ agentId, attempts }) => [agentId, attempts]), [['run4', 1]]);
  await h.advance(2 * hour);
  assert.deepEqual(h.state.reruns, ['s1', 's1']);
  scheduled(h, 'run5');
  h.begin('run5');
  h.complete('run5');
  assert.deepEqual(await h.waits(), []);
});

test('schedule: giữ run đang làm dở thay vì run mới chưa làm gì', async (t) => {
  const h = await setup(t);
  scheduled(h, 'run1');
  await h.failNew('run1', claudeLimit, [toolCall]);
  scheduled(h, 'run2');
  await h.failNew('run2', claudeLimit);
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['run1']);
});

test('schedule mất worktree: đã completed, bị dừng hoặc bị xoá thì bỏ; run-once lỗi thì thử lại', async (t) => {
  const h = await setup(t);
  t.mock.method(console, 'error', () => {});
  for (const schedule of [{ status: 'completed', runs: [] }, { status: 'paused', runs: [] }, undefined]) {
    h.state.schedules.set('s1', schedule);
    scheduled(h, 'run1');
    h.missing.add('/wt/run1');
    await h.failNew('run1', overloaded);
    await h.advance(2 * minute);
    assert.deepEqual(await h.waits(), []);
  }
  assert.deepEqual(h.state.reruns, []);
  h.state.schedules.set('s1', { status: 'active', runs: [] });
  h.state.rerunError = 'Cannot connect to daemon';
  scheduled(h, 'run1');
  await h.failNew('run1', overloaded);
  await h.advance(2 * minute);
  assert.equal(h.state.reruns.length, 1);
  h.state.rerunError = undefined;
  await h.advance(10 * minute);
  assert.equal(h.state.reruns.length, 2);
});

test('tắt công tắc bỏ mọi bản ghi và không nhận thêm; Bỏ chờ chỉ bỏ một agent', async (t) => {
  const h = await setup(t);
  for (const id of ['a', 'b']) {
    h.add(id);
    await h.failNew(id, claudeLimit);
  }
  const [first] = await h.waits();
  assert.equal(await h.engine().cancel(first.id), true);
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['b']);
  await h.engine().setEnabled(false);
  assert.deepEqual(await h.engine().status(), { enabled: false, waits: [] });
  await h.failNew('a', claudeLimit);
  await h.advance(24 * hour);
  assert.equal(h.sends.length, 0);
  await h.engine().setEnabled(true);
  await h.failNew('a', overloaded);
  // Sửa tay settings.json cũng có hiệu lực ở lần xét kế tiếp.
  await h.settings.saveAutoResumeEnabled(false);
  await h.advance(5 * minute);
  assert.equal(h.sends.length, 0);
  assert.deepEqual(await h.waits(), []);
});

test('cleanup dừng timer và không ghi tệp nữa; tệp hỏng không chặn plugin', async (t) => {
  const h = await setup(t);
  h.add('a');
  await h.failNew('a', overloaded);
  assert.equal(h.clock.timers.size, 1);
  // Việc đang dở lúc đóng không được ghi đè tệp mà bản plugin mới đã nhận.
  const cancelling = h.engine().cancel((await h.waits())[0].id);
  h.engine().close();
  await cancelling;
  assert.equal(h.clock.timers.size, 0);
  h.begin('a');
  h.complete('a');
  await h.advance(hour);
  assert.equal(h.clock.timers.size, 0);
  assert.equal(h.sends.length, 0);
  assert.equal((await h.stored()).length, 1);

  const [good] = await h.stored();
  await writeFile(join(h.dataDir, 'auto-resume.json'), JSON.stringify([{ agentId: 'x' }, good]));
  await h.start();
  assert.deepEqual((await h.waits()).map(({ agentId }) => agentId), ['a']);
  h.stop();
  t.mock.method(console, 'error', () => {});
  await writeFile(join(h.dataDir, 'auto-resume.json'), '{hỏng');
  await h.start();
  assert.deepEqual(await h.waits(), []);
  await h.failNew('a', overloaded);
  assert.equal((await h.waits()).length, 1);
});

test('CLI schedule: tham số dạng mảng, không qua shell; nhận ra schedule đã xoá', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'utracode-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'paseo cli');
  const log = join(dir, 'log');
  await writeFile(cli, `#!/bin/sh
for arg in "$@"; do printf '%s\\n' "$arg" >> '${log}'; done
case "$2 $3" in
  "inspect s1") echo '{"id":"s1","status":"active","runs":[{"startedAt":"2026-12-10T14:00:00Z","status":"failed"}]}' ;;
  "run-once s1") echo '{}' ;;
  "run-once s2") echo '{"error":{"message":"Schedule s2 is already running"}}'; exit 1 ;;
  *) echo '{"error":{"message":"Schedule not found: x"}}'; exit 1 ;;
esac
`);
  await chmod(cli, 0o755);
  const schedules = createCliSchedules({ PATH: process.env.PATH, PASEO_CLI: cli, PASEO_HOME: join(dir, 'ho me; $(x)') });
  assert.deepEqual(await schedules.inspect('s1'), { status: 'active', runs: [{ startedAt: '2026-12-10T14:00:00Z' }] });
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['schedule', 'inspect', 's1', '--json', '--home', join(dir, 'ho me; $(x)')]);
  assert.equal(await schedules.inspect('x'), null);
  await schedules.runOnce('s1');
  await schedules.runOnce('s2');
  await assert.rejects(schedules.runOnce('s3'), /not found/);
  await assert.rejects(schedules.inspect('--host=evil'), /không hợp lệ/);
  await assert.rejects(createCliSchedules({}).inspect('s1'), /PASEO_CLI/);
});

test('contribute(): hook thật tạo bản ghi, RPC đánh thức sau reload, lượt xong thì hết chờ', async (t) => {
  const clock = { get now() { return Date.now(); } };
  const daemon = fakeDaemon(clock);
  daemon.add('main');
  daemon.add('worker', { metadata: { [workerDepthKey]: 1 } });
  const file = join(defaultDataDir(), 'auto-resume.json');
  await mkdir(defaultDataDir(), { recursive: true });
  t.after(() => rm(file, { force: true }));
  const until = async (check) => {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await delay(10);
    }
    assert.fail('hết thời gian chờ');
  };
  const load = () => {
    const hooks = new Map();
    const handlers = new Map();
    const cleanup = contribute({
      handle: (contract, handler) => handlers.set(contract.name, handler),
      addHook(name, hook) { hooks.set(name, hook); return () => hooks.delete(name); },
    });
    const unlisten = daemon.listen((name, event) => hooks.get(name === 'turn' ? 'agent.turn.after' : 'agent.archive.after')(event, { paseo: daemon.paseo }));
    const stop = () => { unlisten(); return cleanup(); };
    t.after(stop);
    return { hooks, stop, call: (name, input = {}) => handlers.get(name)(input, { paseo: daemon.paseo }) };
  };

  let plugin = load();
  for (const id of ['worker', 'main']) {
    daemon.begin(id);
    daemon.fail(id, "You've hit your session limit · resets in 2h");
  }
  let status;
  await until(async () => (status = await plugin.call('auto-resume.status')).waits.length);
  assert.equal(status.enabled, true);
  assert.deepEqual(status.waits.map(({ agentId, kind, phase }) => [agentId, kind, phase]), [['main', 'limit', 'waiting']]);
  // Như Paseo: chờ cleanup xong rồi mới coi plugin đã dừng.
  await plugin.stop();
  assert.equal(plugin.hooks.size, 0);

  const [stored] = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify([{ ...stored, resumeAt: new Date(Date.now() - 1_000).toISOString() }]));
  plugin = load();
  await delay(30);
  assert.equal(daemon.sends.length, 0);
  await plugin.call('bot.status');
  await until(() => daemon.sends.length);
  assert.deepEqual([daemon.sends[0].id, daemon.sends[0].text, daemon.sends[0].messageId], ['main', resumeText('limit'), resumeMessageId(stored)]);
  daemon.complete('main');
  await until(async () => !(await plugin.call('auto-resume.status')).waits.length);

  daemon.begin('main');
  daemon.fail('main', overloaded);
  await until(async () => (status = await plugin.call('auto-resume.status')).waits.length);
  assert.deepEqual((await plugin.call('auto-resume.cancel', { id: status.waits[0].id })).waits, []);
  assert.deepEqual(await plugin.call('auto-resume.save', { enabled: false }), { enabled: false, waits: [] });
  assert.equal((await plugin.call('auto-resume.save', { enabled: true })).enabled, true);
});
