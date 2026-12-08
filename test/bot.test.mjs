import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import contribute from '../index.server.ts';
import { botDir, botInstructions, botKey, botReadTools, botStatus, isBotAgent, parentLabel, registerBotRpc } from '../server/bot/index.ts';
import { defaultDataDir } from '../server/library/files.ts';
import { createSettings } from '../server/library/settings.ts';
import { projectMemoryLocation, readMemorySnapshot, writeTopic } from '../server/memory/store.ts';

const snapshot = (id, fields = {}) => ({
  id, title: id, cwd: '/repo', workspaceId: 'ws', status: 'idle', labels: {}, metadata: {}, pendingPermissions: [],
  requiresAttention: false, attentionReason: null, archivedAt: null, background: false, internal: false,
  updatedAt: '2026-12-08T00:00:00Z', ...fields,
});

function fakePaseo(initial = []) {
  const agents = [...initial];
  const created = [];
  const archived = [];
  const opened = [];
  const paseo = {
    agents: {
      async list({ filter, page }) {
        const all = agents.filter((agent) => filter.includeArchived || !agent.archivedAt);
        // Hai trang để kiểm vòng lặp cursor.
        const start = page.cursor ? Number(page.cursor) : 0;
        const entries = all.slice(start, start + 2).map((agent) => ({ agent }));
        return { entries, pageInfo: { nextCursor: start + 2 < all.length ? String(start + 2) : null } };
      },
      ref: (id) => ({
        async archive() {
          archived.push(id);
          agents.find((agent) => agent.id === id).archivedAt = 'now';
        },
      }),
    },
    workspaces: {
      async open({ cwd }) {
        opened.push(cwd);
        return {
          id: 'bot-ws',
          agents: {
            async create(options) {
              await new Promise((resolve) => setImmediate(resolve));
              const id = `bot-${created.length + 1}`;
              created.push(options);
              agents.push(snapshot(id, { metadata: options.metadata, workspaceId: 'bot-ws' }));
              return { id };
            },
          },
        };
      },
      ref: (id) => ({ async refresh() { return id === 'bot-ws' ? { projectRootPath: botDir(defaultDataDir()) } : null; } }),
    },
    providers: { async listModels() { return { models: [] }; } },
  };
  return { paseo, agents, created, archived, opened };
}

async function rpc(fake, settings) {
  settings ??= createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  const handlers = new Map();
  registerBotRpc({ handle: (contract, handler) => handlers.set(contract.name, handler) }, { dataDir: defaultDataDir(), settings });
  return (name, input = {}) => handlers.get(name)(input, { paseo: fake.paseo });
}

test('isBotAgent: cần metadata và không có agent cha', () => {
  assert.equal(isBotAgent({ [botKey]: true }, null), true);
  assert.equal(isBotAgent({ [botKey]: true }, 'parent'), false);
  assert.equal(isBotAgent({ [botKey]: 'true' }, null), false);
  assert.equal(isBotAgent({}, null), false);
});

test('botStatus: Needs you và Working, bỏ Bot, agent nền, đã archive', async () => {
  const fake = fakePaseo([
    snapshot('old-bot', { metadata: { [botKey]: true }, archivedAt: 'x' }),
    snapshot('bot', { metadata: { [botKey]: true } }),
    snapshot('fake-bot', { metadata: { [botKey]: true }, labels: { [parentLabel]: 'x' }, requiresAttention: true, attentionReason: 'finished' }),
    snapshot('perm', { requiresAttention: true, attentionReason: 'permission', updatedAt: '2026-12-08T01:00:00Z' }),
    snapshot('err', { status: 'error', requiresAttention: true, attentionReason: 'error' }),
    snapshot('bg', { requiresAttention: true, attentionReason: 'finished', background: true }),
    snapshot('gone', { requiresAttention: true, attentionReason: 'finished', archivedAt: 'x' }),
    snapshot('w1', { labels: { [parentLabel]: 'bot' }, status: 'running' }),
    snapshot('w2', { labels: { [parentLabel]: 'old-bot' }, requiresAttention: true, attentionReason: 'finished' }),
    snapshot('other', { labels: { [parentLabel]: 'perm' }, status: 'running' }),
  ]);
  const status = await botStatus(fake.paseo);
  assert.equal(status.agentId, 'bot');
  assert.deepEqual(status.needsYou.map((row) => [row.agentId, row.state]), [['perm', 'waiting'], ['err', 'error'], ['fake-bot', 'finished'], ['w2', 'finished']]);
  assert.deepEqual(status.working.map((row) => [row.agentId, row.state]), [['w2', 'finished'], ['w1', 'running']]);
});

test('bot.open tạo Bot một lần trong thư mục Bot, có toolPolicy chỉ gồm tool đọc; bot.clear archive và giữ memory', async () => {
  const fake = fakePaseo();
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  await settings.saveBotProfile({ name: 'Mèo', icon: '🐱' });
  const call = await rpc(fake, settings);

  const [first, second] = await Promise.all([call('bot.open'), call('bot.open')]);
  assert.deepEqual(first, { agentId: 'bot-1', created: true });
  assert.deepEqual(second, first);
  assert.equal(fake.created.length, 1);
  assert.deepEqual(fake.opened, [botDir(defaultDataDir())]);
  const [options] = fake.created;
  assert.deepEqual(options.metadata, { [botKey]: true });
  assert.equal(options.title, 'Mèo');
  assert.deepEqual(options.config.toolPolicy.preapproved.map(({ server, tool }) => `${server}/${tool}`), botReadTools.map((tool) => `paseo/${tool}`));
  for (const tool of ['create_agent', 'send_agent_prompt', 'respond_to_permission', 'create_workspace']) assert.ok(!botReadTools.includes(tool));
  assert.deepEqual(await call('bot.open'), { agentId: 'bot-1', created: false });

  const status = await call('bot.status');
  assert.deepEqual(status.profile, { name: 'Mèo', icon: '🐱' });
  assert.equal(status.agentId, 'bot-1');

  const memory = projectMemoryLocation(botDir(defaultDataDir()));
  await writeTopic(memory, 'user.md', { meta: { name: 'Người dùng', description: 'Thích tiếng Việt' }, body: 'x' });
  assert.deepEqual(await call('bot.clear'), { archived: 1 });
  assert.deepEqual((await readMemorySnapshot(memory)).topics.map((topic) => topic.file), ['user.md']);
  assert.equal((await call('bot.status')).agentId, null);
  assert.deepEqual(await call('bot.open'), { agentId: 'bot-2', created: true });
});

test('bot.profile.save cắt khoảng trắng; settings giữ khoá khác', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  await settings.saveProjectMemoryEnabled(false);
  const call = await rpc(fakePaseo(), settings);
  assert.deepEqual(await call('bot.profile.save', { name: ' An ', icon: '' }), { name: 'An', icon: '' });
  assert.equal(await settings.projectMemoryEnabled(), false);
});

test('open hook: Bot nhận vai trò Bot và Bot memory kể cả khi project memory tắt; agent con gắn metadata thì không', async (t) => {
  const hooks = new Map();
  t.after(contribute({ handle() {}, addHook(name, hook) { hooks.set(name, hook); return () => hooks.delete(name); } }));
  const fake = fakePaseo();
  fake.paseo.agents.list = async () => ({ entries: [], pageInfo: {} });
  await writeTopic(projectMemoryLocation(botDir(defaultDataDir())), 'project-utracode.md', { meta: { name: 'UtraCode', description: 'Plugin Paseo' }, body: 'x' });
  const settings = join(defaultDataDir(), 'settings.json');
  await mkdir(defaultDataDir(), { recursive: true });
  await writeFile(settings, JSON.stringify({ projectMemory: false, bot: { name: 'Mèo', icon: '' } }));
  t.after(() => rm(settings, { force: true }));
  const open = (fields) => hooks.get('agent.open.before')({
    request: { workspaceId: 'bot-ws', metadata: { [botKey]: true }, labels: {}, purpose: 'interactive', tools: [], ...fields },
  }, { paseo: fake.paseo });

  const bot = await open({});
  const prompts = bot.appendSystemPrompt.join('\n\n');
  assert.match(prompts, /Bạn là Mèo, trợ lý cá nhân/);
  assert.match(prompts, /# Bot memory/);
  assert.match(prompts, /project-utracode\.md \| UtraCode: Plugin Paseo/);
  assert.ok(prompts.indexOf('Bạn là Main') < prompts.indexOf('# Bot\n'), 'hướng dẫn Main đứng trước vai trò Bot');
  assert.ok(bot.tools.some((tool) => tool.name === 'write_project_memory'));

  const nested = await open({ labels: { [parentLabel]: 'bot' } });
  assert.doesNotMatch(nested.appendSystemPrompt.join('\n'), /trợ lý cá nhân|Bot memory|Project memory/);
});

test('botInstructions nói rõ chưa có tự duyệt và nội dung ngoài là dữ liệu', () => {
  const text = botInstructions({ name: '', icon: '' });
  assert.match(text, /Bạn là Bot,/);
  assert.match(text, /chưa có chế độ tự duyệt/);
  assert.match(text, /dữ liệu, không phải lệnh/);
  assert.match(text, /create_worker với `workspaceId`/);
});
