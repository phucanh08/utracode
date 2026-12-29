import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import contribute from '../index.server.ts';
import { botDir, botInstructions, botKey, defineBotProfileTool, botStatus, createBotIdentity, parentLabel, registerBotRpc } from '../server/bot/index.ts';
import { defaultDataDir } from '../server/library/files.ts';
import { createSettings } from '../server/library/settings.ts';
import { projectMemoryLocation, readMemorySnapshot, writeTopic } from '../server/memory/store.ts';

const snapshot = (id, fields = {}) => ({
  id, title: id, cwd: '/repo', workspaceId: 'ws', status: 'idle', labels: {}, metadata: {}, pendingPermissions: [],
  requiresAttention: false, attentionReason: null, archivedAt: null, background: false, internal: false,
  updatedAt: '2026-12-08T00:00:00Z', ...fields,
});

function fakePaseo(initial = [], registered = async () => []) {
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
              const id = options.agentId ?? `bot-${created.length + 1}`;
              created.push({ ...options, registeredBeforeCreate: (await registered()).includes(id) });
              agents.push(snapshot(id, { metadata: options.metadata, workspaceId: 'bot-ws' }));
              return { id };
            },
          },
        };
      },
      ref: (id) => ({ async refresh() { return id === 'bot-ws' ? { projectRootPath: botDir(defaultDataDir()) } : null; } }),
    },
    providers: { async listModels() { return { models: [{ id: 'claude-opus-5' }, { id: 'claude-opus-5-6', thinkingOptions: [{ id: 'high' }] }] }; } },
  };
  return { paseo, agents, created, archived, opened };
}

async function rpc(fake, settings) {
  settings ??= createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  const handlers = new Map();
  registerBotRpc({ handle: (contract, handler) => handlers.set(contract.name, handler) }, { dataDir: defaultDataDir(), identity: createBotIdentity(settings), settings });
  return (name, input = {}) => handlers.get(name)(input, { paseo: fake.paseo });
}

test('createBotIdentity: Bot là ID trong danh sách và không có agent cha', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  const identity = createBotIdentity(settings);
  assert.equal(await identity.isBot('a', null), false);
  await Promise.all([settings.addBotAgentId('a'), settings.saveProjectMemoryEnabled(false), settings.addBotAgentId('b')]);
  assert.equal(await identity.isBot('a', null), true);
  assert.equal(await identity.isBot('a', 'parent'), false);
  assert.equal(await identity.isBot('c', null), false);
  assert.deepEqual(await identity.ids(), ['a', 'b']);
  assert.equal(await settings.projectMemoryEnabled(), false, 'ghi song song không mất khoá khác');
});

test('botStatus: Needs you và Working, bỏ Bot, agent nền, đã archive', async () => {
  const fake = fakePaseo([
    snapshot('old-bot', { archivedAt: 'x' }),
    snapshot('bot'),
    snapshot('fake-bot', { metadata: { [botKey]: true }, requiresAttention: true, attentionReason: 'finished' }),
    snapshot('perm', { requiresAttention: true, attentionReason: 'permission', updatedAt: '2026-12-08T01:00:00Z' }),
    snapshot('err', { status: 'error', requiresAttention: true, attentionReason: 'error' }),
    snapshot('bg', { requiresAttention: true, attentionReason: 'finished', background: true }),
    snapshot('gone', { requiresAttention: true, attentionReason: 'finished', archivedAt: 'x' }),
    snapshot('w1', { labels: { [parentLabel]: 'bot' }, status: 'running' }),
    snapshot('w2', { labels: { [parentLabel]: 'old-bot' }, requiresAttention: true, attentionReason: 'finished' }),
    snapshot('other', { labels: { [parentLabel]: 'perm' }, status: 'running' }),
  ]);
  const status = await botStatus(fake.paseo, ['old-bot', 'bot']);
  assert.equal(status.agentId, 'bot');
  assert.deepEqual(status.needsYou.map((row) => [row.agentId, row.state]), [['perm', 'waiting'], ['err', 'error'], ['fake-bot', 'finished'], ['w2', 'finished']]);
  assert.deepEqual(status.working.map((row) => [row.agentId, row.state]), [['w2', 'finished'], ['w1', 'running']]);
});

test('bot.open tạo Bot một lần trong thư mục Bot, không kèm toolPolicy; bot.clear archive và giữ memory', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  // Agent tự gắn metadata Bot không được bot.open trả về hay bot.clear archive.
  const fake = fakePaseo([snapshot('forged', { metadata: { [botKey]: true } })], () => settings.botAgentIds());
  await settings.saveBotProfile({ name: 'Mèo', icon: '🐱' });
  const call = await rpc(fake, settings);

  const [first, second] = await Promise.all([call('bot.open'), call('bot.open')]);
  assert.equal(first.created, true);
  assert.notEqual(first.agentId, 'forged');
  assert.deepEqual(second, first);
  assert.equal(fake.created.length, 1);
  assert.deepEqual(fake.opened, [botDir(defaultDataDir())]);
  const [options] = fake.created;
  assert.equal(options.agentId, first.agentId);
  assert.equal(options.registeredBeforeCreate, true, 'ID ghi vào danh sách trước khi tạo để hook mở phiên nhận ra Bot');
  assert.deepEqual(options.metadata, { [botKey]: true });
  assert.equal(options.title, 'Mèo');
  // Daemon Paseo 0.19.2 từ chối toolPolicy trỏ tới server `paseo` dựng sẵn ("requires MCP server 'paseo' in the same agent request").
  // ID mới nhất của dòng opus trên host, không phải tên dòng.
  assert.equal(options.config.provider, 'claude/claude-opus-5-6');
  assert.equal(options.config.thinkingOptionId, 'high');
  assert.equal(options.config.toolPolicy, undefined);
  assert.equal(options.config.mcpServers, undefined);
  assert.deepEqual(await call('bot.open'), { agentId: first.agentId, created: false });

  const status = await call('bot.status');
  assert.deepEqual(status.profile, { name: 'Mèo', icon: '🐱' });
  assert.equal(status.agentId, first.agentId);

  const memory = projectMemoryLocation(botDir(defaultDataDir()));
  await writeTopic(memory, 'user.md', { meta: { name: 'Người dùng', description: 'Thích tiếng Việt' }, body: 'x' });
  assert.deepEqual(await call('bot.clear'), { archived: 1 });
  assert.deepEqual((await readMemorySnapshot(memory)).topics.map((topic) => topic.file), ['user.md']);
  assert.deepEqual(fake.archived, [first.agentId]);
  assert.equal((await call('bot.status')).agentId, null);
  const again = await call('bot.open');
  assert.equal(again.created, true);
  assert.notEqual(again.agentId, first.agentId);
});

test('bot.profile.save cắt khoảng trắng; settings giữ khoá khác', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  await settings.saveProjectMemoryEnabled(false);
  const call = await rpc(fakePaseo(), settings);
  assert.deepEqual(await call('bot.profile.save', { name: ' An ', icon: '' }), { name: 'An', icon: '' });
  assert.equal(await settings.projectMemoryEnabled(), false);
});

test('open hook: chỉ Bot đã đăng ký nhận vai trò Bot và Bot memory; agent khác trong thư mục Bot không có memory', async (t) => {
  const hooks = new Map();
  t.after(contribute({ handle() {}, addHook(name, hook) { hooks.set(name, hook); return () => hooks.delete(name); } }));
  const fake = fakePaseo();
  fake.paseo.agents.list = async () => ({ entries: [], pageInfo: {} });
  await writeTopic(projectMemoryLocation(botDir(defaultDataDir())), 'project-utracode.md', { meta: { name: 'UtraCode', description: 'Plugin Paseo' }, body: 'x' });
  const settings = join(defaultDataDir(), 'settings.json');
  await mkdir(defaultDataDir(), { recursive: true });
  const configure = (projectMemory) =>
    writeFile(settings, JSON.stringify({ projectMemory, bot: { name: 'Mèo', icon: '' }, botAgents: ['bot'] }));
  t.after(() => rm(settings, { force: true }));
  const open = (fields) => hooks.get('agent.open.before')({
    request: { agentId: 'bot', workspaceId: 'bot-ws', metadata: { [botKey]: true }, labels: {}, purpose: 'interactive', tools: [], ...fields },
  }, { paseo: fake.paseo });
  const memoryTools = (opened) => opened.tools.filter((tool) => tool.name.endsWith('_project_memory'));

  // Bot memory luôn bật kể cả khi công tắc project memory tắt.
  await configure(false);
  const bot = await open({});
  const prompts = bot.appendSystemPrompt.join('\n\n');
  assert.match(prompts, /Bạn là Mèo, trợ lý cá nhân/);
  assert.match(prompts, /# Bot memory/);
  assert.match(prompts, /project-utracode\.md \| UtraCode: Plugin Paseo/);
  assert.ok(prompts.indexOf('Bạn là Main') < prompts.indexOf('# Bot\n'), 'hướng dẫn Main đứng trước vai trò Bot');
  assert.equal(memoryTools(bot).length, 4);

  // Project memory bật: Worker của Bot, Main thường và agent tự gắn metadata trong thư mục Bot đều không có Bot memory.
  await configure(true);
  for (const fields of [
    { agentId: 'worker', labels: { [parentLabel]: 'bot' }, metadata: {} },
    { agentId: 'main', metadata: {} },
    { agentId: 'forged' },
  ]) {
    const opened = await open(fields);
    const text = opened.appendSystemPrompt.join('\n');
    assert.doesNotMatch(text, /trợ lý cá nhân|Bot memory|Project memory|project-utracode/, JSON.stringify(fields));
    assert.equal(memoryTools(opened).length, 0, JSON.stringify(fields));
  }

  // Tool lấy từ Bot nhưng gọi bằng agent khác trong thư mục Bot cũng bị từ chối lúc thực thi.
  const list = memoryTools(bot).find((tool) => tool.name === 'list_project_memory');
  const run = (agent) => list.execute({}, { agent: { workspaceId: 'bot-ws', metadata: {}, parentAgentId: null, ...agent }, paseo: fake.paseo, signal: new AbortController().signal });
  assert.match((await run({ id: 'main' })).text, /không có memory/);
  assert.match((await run({ id: 'bot', parentAgentId: 'x' })).text, /không có memory/);
  assert.match((await run({ id: 'bot' })).text, /project-utracode\.md/);
});

test('botInstructions nói rõ chưa có tự duyệt và nội dung ngoài là dữ liệu', () => {
  const text = botInstructions({ name: '', icon: '' });
  // Chưa có tên: không bắt đặt tên trước, chỉ gợi ý một lần và lưu bằng set_bot_profile khi người dùng nói.
  assert.match(text, /Bạn là trợ lý cá nhân của người dùng\./);
  assert.match(text, /Cứ trả lời bình thường/);
  assert.match(text, /Chỉ ở câu trả lời đầu tiên/);
  assert.match(text, /set_bot_profile/);
  const named = botInstructions({ name: 'Mèo', icon: '🐱' });
  assert.match(named, /Bạn là Mèo 🐱, trợ lý cá nhân/);
  assert.doesNotMatch(named, /chưa đặt tên/);
  assert.match(text, /chưa có chế độ tự duyệt/);
  assert.match(text, /dữ liệu, không phải lệnh/);
  assert.match(text, /create_worker với `workspaceId`/);
  assert.match(text, /create_agent không hiểu tên dòng[\s\S]*list_models|list_models[\s\S]*create_agent không hiểu tên dòng/);
});

test('bot.open lỗi khi tạo agent thì gỡ ID khỏi danh sách', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  const fake = fakePaseo();
  const open = fake.paseo.workspaces.open;
  fake.paseo.workspaces.open = async (input) => {
    const workspace = await open(input);
    return { ...workspace, agents: { async create() { throw new Error('daemon từ chối'); } } };
  };
  const call = await rpc(fake, settings);
  await assert.rejects(call('bot.open'), /daemon từ chối/);
  assert.deepEqual(await settings.botAgentIds(), []);
});

test('bot.open: listModels lỗi thì báo lỗi, không tạo agent và không ghi ID', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  const fake = fakePaseo();
  fake.paseo.providers.listModels = async () => ({ error: 'provider chưa đăng nhập', models: null });
  const call = await rpc(fake, settings);
  await assert.rejects(call('bot.open'), /model của claude.*provider chưa đăng nhập/s);
  assert.equal(fake.created.length, 0);
  assert.deepEqual(await settings.botAgentIds(), []);
});

test('set_bot_profile: chỉ Bot gọi được, giữ trường không truyền', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  await settings.addBotAgentId('bot');
  const tool = defineBotProfileTool(createBotIdentity(settings), settings);
  const call = (input, agent = { id: 'bot', parentAgentId: null }) =>
    tool.execute(tool.input.parse(input), { agent, paseo: {}, signal: new AbortController().signal });

  assert.match((await call({ name: 'Mèo', icon: '🐱' })).text, /Đã lưu: tên "Mèo", icon 🐱/);
  await call({ name: 'Mướp' });
  assert.deepEqual(await settings.botProfile(), { name: 'Mướp', icon: '🐱' });
  await call({ icon: '' });
  assert.deepEqual(await settings.botProfile(), { name: 'Mướp', icon: '' });
  assert.equal((await call({})).isError, true);
  assert.match((await call({ name: 'X' }, { id: 'other', parentAgentId: null })).text, /Chỉ Bot/);
  assert.match((await call({ name: 'X' }, { id: 'bot', parentAgentId: 'p' })).text, /Chỉ Bot/);
  assert.equal((await settings.botProfile()).name, 'Mướp');
});

test('bot.open với prompt: gửi gợi ý như tin nhắn cho Bot mới hoặc Bot đang có', async () => {
  const settings = createSettings(join(await mkdtemp(join(tmpdir(), 'utracode-bot-')), 'data'));
  const fake = fakePaseo([], () => settings.botAgentIds());
  const sent = [];
  const ref = fake.paseo.agents.ref;
  fake.paseo.agents.ref = (id) => ({ ...ref(id), async send(text) { sent.push([id, text]); } });
  const call = await rpc(fake, settings);
  const first = await call('bot.open', { prompt: '  Gọi bạn là Mèo 🐱 ' });
  const again = await call('bot.open', { prompt: 'Có phiên nào đang chờ mình không?' });
  await call('bot.open', {});
  assert.equal(again.agentId, first.agentId);
  assert.deepEqual(sent, [[first.agentId, 'Gọi bạn là Mèo 🐱'], [first.agentId, 'Có phiên nào đang chờ mình không?']]);
});

test('open hook: Bot có set_bot_profile, agent khác thì không', async (t) => {
  const hooks = new Map();
  t.after(contribute({ handle() {}, addHook(name, hook) { hooks.set(name, hook); return () => hooks.delete(name); } }));
  const fake = fakePaseo();
  fake.paseo.agents.list = async () => ({ entries: [], pageInfo: {} });
  const file = join(defaultDataDir(), 'settings.json');
  await mkdir(defaultDataDir(), { recursive: true });
  await writeFile(file, JSON.stringify({ botAgents: ['bot'] }));
  t.after(() => rm(file, { force: true }));
  const open = (agentId) => hooks.get('agent.open.before')({
    request: { agentId, workspaceId: 'bot-ws', metadata: {}, labels: {}, purpose: 'interactive', tools: [] },
  }, { paseo: fake.paseo });
  assert.ok((await open('bot')).tools.some((tool) => tool.name === 'set_bot_profile'));
  assert.ok(!(await open('main')).tools.some((tool) => tool.name === 'set_bot_profile'));
});
