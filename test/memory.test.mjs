import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  MemoryError, deleteTopic, formatIndex, memoryDir, parseTopic, projectMemoryLocation, readMemoryFile,
  readMemorySnapshot, splitIndex, truncateNotes, writeMemoryNotes, writeTopic,
} from '../server/memory/store.ts';
import { buildMemoryPrompt } from '../server/memory/prompt.ts';

const project = async () => projectMemoryLocation(await mkdtemp(join(tmpdir(), 'utracode-mem-')));
const meta = (name = 'Lint', description = 'Luôn chạy lint sau mỗi thay đổi') => ({ name, description });

test('memory trống: snapshot rỗng, không tạo thư mục', async () => {
  const location = await project();
  assert.deepEqual(await readMemorySnapshot(location), { notes: null, topics: [] });
  await assert.rejects(readdir(memoryDir(location)), { code: 'ENOENT' });
});

test('writeTopic: ghi header, tạo .gitignore và tự sinh mục lục', async () => {
  const location = await project();
  await writeTopic(location, 'lint.md', { meta: { ...meta(), metadata: { type: 'rule' } }, body: 'Chạy `npm run lint`.' });
  const dir = memoryDir(location);
  assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), '*\n');
  assert.equal(
    await readFile(join(dir, 'lint.md'), 'utf8'),
    '---\nname: Lint\ndescription: Luôn chạy lint sau mỗi thay đổi\nmetadata:\n  type: rule\n---\n\nChạy `npm run lint`.\n',
  );
  const index = await readFile(join(dir, 'MEMORY.md'), 'utf8');
  assert.match(index, /- \[Lint\]\(lint\.md\) — Luôn chạy lint sau mỗi thay đổi/);
  const snapshot = await readMemorySnapshot(location);
  assert.equal(snapshot.notes.content, '');
  assert.deepEqual(snapshot.topics, [{ file: 'lint.md', status: 'ok', ...meta(), metadata: { type: 'rule' } }]);
});

test('writeMemoryNotes giữ ghi chú, bỏ khối mục lục agent tự viết và sinh lại', async () => {
  const location = await project();
  await writeTopic(location, 'a.md', { meta: meta('A', 'mô tả A'), body: 'x' });
  await writeMemoryNotes(location, 'Ghi chú chung.\n\n<!-- utracode:topics — plugin tự sinh từ header các topic, đừng sửa tay -->\n- [Giả](gia.md) — sai\n<!-- /utracode:topics -->\n');
  const index = await readMemoryFile(location, 'MEMORY.md');
  assert.match(index, /^Ghi chú chung\.\n\n<!-- utracode:topics/);
  assert.match(index, /\[A\]\(a\.md\)/);
  assert.doesNotMatch(index, /gia\.md/);
  // Ghi topic sau đó không mất ghi chú.
  await writeTopic(location, 'b.md', { meta: meta('B', 'mô tả B'), body: 'y' });
  const snapshot = await readMemorySnapshot(location);
  assert.equal(snapshot.notes.content, 'Ghi chú chung.');
  assert.deepEqual(snapshot.topics.map((t) => t.file), ['a.md', 'b.md']);
});

test('deleteTopic xoá tệp và dòng mục lục; MEMORY.md không xoá được', async () => {
  const location = await project();
  await writeTopic(location, 'a.md', { meta: meta('A', 'mô tả A'), body: 'x' });
  await deleteTopic(location, 'a.md');
  assert.doesNotMatch(await readMemoryFile(location, 'MEMORY.md'), /a\.md/);
  await assert.rejects(deleteTopic(location, 'a.md'), /Không có tệp memory "a\.md"/);
  await assert.rejects(deleteTopic(location, 'MEMORY.md'), MemoryError);
});

test('ghi song song không làm mất dòng mục lục', async () => {
  const location = await project();
  await Promise.all(Array.from({ length: 12 }, (_, i) =>
    writeTopic(location, `t${i}.md`, { meta: meta(`T${i}`, `mô tả ${i}`), body: String(i) })));
  const index = await readMemoryFile(location, 'MEMORY.md');
  for (let i = 0; i < 12; i++) assert.match(index, new RegExp(`\\(t${i}\\.md\\)`));
});

test('từ chối tên tệp lạ, metadata thiếu hoặc nhiều dòng, tệp quá lớn', async () => {
  const location = await project();
  for (const bad of ['../x.md', 'a/b.md', '.hidden.md', 'a.txt', '']) {
    await assert.rejects(async () => writeTopic(location, bad, { meta: meta(), body: '' }), /không hợp lệ/);
  }
  await assert.rejects(async () => writeTopic(location, 'a.md', { meta: { name: 'A' }, body: '' }), /description/);
  await assert.rejects(async () => writeTopic(location, 'a.md', { meta: meta('A\nB'), body: '' }), /một dòng/);
  await assert.rejects(async () => writeTopic(location, 'MEMORY.md', { meta: meta(), body: '' }), /mục lục/);
  await assert.rejects(writeTopic(location, 'a.md', { meta: meta(), body: 'x'.repeat(70 * 1024) }), /vượt giới hạn/);
});

test('topic có header hỏng được liệt kê kèm lỗi, không chặn snapshot', async () => {
  const location = await project();
  await mkdir(memoryDir(location), { recursive: true });
  await writeFile(join(memoryDir(location), 'raw.md'), 'không có header');
  await writeFile(join(memoryDir(location), 'bad.md'), '---\nname: X\n---\nthân');
  await writeFile(join(memoryDir(location), 'note.txt'), 'bỏ qua');
  const { topics } = await readMemorySnapshot(location);
  assert.deepEqual(topics.map((t) => [t.file, t.status]), [['bad.md', 'invalid'], ['raw.md', 'invalid']]);
  assert.match(topics[0].problem, /description/);
});

test('từ chối liên kết tượng trưng ở .utracode, memory hoặc tệp', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'utracode-out-'));
  await mkdir(join(outside, 'memory'));
  await writeFile(join(outside, 'memory', 'MEMORY.md'), 'ngoài repo');
  const a = await project();
  await symlink(outside, join(a.root, '.utracode'));
  await assert.rejects(writeTopic(a, 'x.md', { meta: meta(), body: '' }), /liên kết tượng trưng/);
  await assert.rejects(readMemorySnapshot(a), /liên kết tượng trưng/);

  const b = await project();
  await mkdir(join(b.root, '.utracode'));
  await symlink(join(outside, 'memory'), join(b.root, '.utracode', 'memory'));
  await assert.rejects(readMemorySnapshot(b), /liên kết tượng trưng/);

  const c = await project();
  await mkdir(memoryDir(c), { recursive: true });
  await writeFile(join(outside, 'secret.md'), '---\nname: S\ndescription: d\n---\nbí mật');
  await symlink(join(outside, 'secret.md'), join(memoryDir(c), 'secret.md'));
  await assert.rejects(readMemoryFile(c, 'secret.md'), /Không đọc được/);
  // Liệt kê bỏ qua tệp là liên kết tượng trưng, nên nội dung ngoài repo không vào prompt.
  assert.deepEqual((await readMemorySnapshot(c)).topics, []);
});

test('parseTopic, splitIndex, formatIndex, truncateNotes', () => {
  assert.deepEqual(parseTopic('---\nname: A\ndescription: d\n---\n\nthân\n'), { status: 'ok', meta: { name: 'A', description: 'd' }, body: '\nthân\n' });
  assert.equal(parseTopic('---\n: [\n---\n').status, 'invalid');
  assert.equal(splitIndex('ghi chú\n'), 'ghi chú');
  assert.equal(splitIndex(formatIndex('ghi chú', [])), 'ghi chú');
  assert.match(formatIndex('', []), /\(chưa có topic\)/);
  const long = Array.from({ length: 250 }, (_, i) => `dòng ${i}`).join('\n');
  assert.deepEqual(truncateNotes(long), { content: long.split('\n').slice(0, 200).join('\n'), truncated: true });
  const wide = 'ạ'.repeat(20 * 1024);
  const cut = truncateNotes(wide);
  assert.equal(cut.truncated, true);
  assert.ok(Buffer.byteLength(cut.content) <= 25 * 1024);
  assert.doesNotMatch(cut.content, /�/);
});

test('buildMemoryPrompt: ghi chú, header topic có giới hạn, không có thân topic', () => {
  const topics = Array.from({ length: 62 }, (_, i) => ({ file: `t${i}.md`, status: 'ok', name: `T${i}`, description: `d${i}` }));
  const prompt = buildMemoryPrompt({
    title: 'Project memory', intro: 'Memory chung.', dir: '/repo/.utracode/memory',
    snapshot: { notes: { content: 'Ghi chú', truncated: true }, topics },
  });
  assert.match(prompt, /^# Project memory\n\nMemory chung\. Thư mục: \/repo\/\.utracode\/memory\./);
  assert.match(prompt, /## Ghi chú \(MEMORY\.md\)\n\nGhi chú/);
  assert.match(prompt, /bị cắt còn 200 dòng/);
  assert.match(prompt, /- t59\.md \| T59: d59/);
  assert.doesNotMatch(prompt, /t60\.md/);
  assert.match(prompt, /…và 2 topic nữa/);
  assert.match(buildMemoryPrompt({ title: 'M', intro: 'i', dir: '/d', snapshot: { notes: null, topics: [] } }), /chưa có topic nào/);
});

import contribute from '../index.server.ts';
import { defaultDataDir } from '../server/library/files.ts';
import { workerDepthKey } from '../shared/profiles.ts';
import { rm } from 'node:fs/promises';

function openHook(t) {
  const hooks = new Map();
  t.after(contribute({
    handle() {},
    addHook(name, hook) {
      hooks.set(name, hook);
      return () => hooks.delete(name);
    },
  }));
  return hooks.get('agent.open.before');
}

const fakePaseo = (roots) => ({
  agents: { async list() { return { entries: [], pageInfo: {} }; } },
  workspaces: { ref: (id) => ({ async refresh() { return roots[id] ? { projectRootPath: roots[id] } : null; } }) },
});
const memoryTools = ['list_project_memory', 'read_project_memory', 'write_project_memory', 'delete_project_memory'];

test('open hook: thêm project memory cho Main và Worker, bỏ agent nền, theo toggle host', async (t) => {
  const open = openHook(t);
  const location = await project();
  await writeTopic(location, 'lint.md', { meta: meta(), body: 'thân bí mật' });
  const paseo = fakePaseo({ ws: location.root });
  const run = (fields = {}) => open({ request: { workspaceId: 'ws', metadata: {}, purpose: 'interactive', tools: [], ...fields } }, { paseo });

  const main = await run();
  const prompt = main.appendSystemPrompt.at(-1);
  assert.match(prompt, /^# Project memory/);
  assert.match(prompt, /- lint\.md \| Lint: Luôn chạy lint/);
  assert.doesNotMatch(prompt, /thân bí mật/);
  assert.ok(main.appendSystemPrompt.length >= 2, 'giữ chỉ dẫn Main');
  for (const name of [...memoryTools, 'create_worker']) assert.ok(main.tools.some((tool) => tool.name === name), name);

  const worker = await run({ metadata: { [workerDepthKey]: 1 } });
  assert.match(worker.appendSystemPrompt.at(-1), /^# Project memory/);

  for (const fields of [{ background: true }, { workspaceId: 'other' }, { workspaceId: null }]) {
    const opened = await run(fields);
    assert.ok(!opened.tools.some((tool) => memoryTools.includes(tool.name)), JSON.stringify(fields));
  }
  assert.equal(await run({ purpose: 'history' }), undefined);

  const settings = join(defaultDataDir(), 'settings.json');
  await mkdir(defaultDataDir(), { recursive: true });
  await writeFile(settings, JSON.stringify({ projectMemory: false }));
  t.after(() => rm(settings, { force: true }));
  assert.ok(!(await run()).tools.some((tool) => memoryTools.includes(tool.name)));
});

test('tool memory ghi vào root checkout của project, nhận header trong content', async (t) => {
  const open = openHook(t);
  const location = await project();
  const paseo = fakePaseo({ ws: location.root });
  const opened = await open({ request: { workspaceId: 'ws', metadata: {}, purpose: 'interactive', tools: [] } }, { paseo });
  const tool = (name) => opened.tools.find((entry) => entry.name === name);
  const call = (name, input, agent = { workspaceId: 'ws', metadata: {} }) =>
    tool(name).execute(tool(name).input.parse(input), { agent, paseo, signal: new AbortController().signal });

  assert.match((await call('write_project_memory', { file: 'deploy.md', content: 'Deploy thứ Sáu.', name: 'Deploy', description: 'Lịch deploy' })).text, /Đã lưu deploy\.md/);
  assert.match((await call('write_project_memory', { file: 'raw.md', content: '---\nname: Raw\ndescription: viết sẵn header\n---\nthân' })).text, /Đã lưu raw\.md/);
  const both = await call('write_project_memory', { file: 'x.md', content: '---\nname: X\ndescription: d\n---\n', name: 'X' });
  assert.equal(both.isError, true);
  assert.equal((await call('write_project_memory', { file: 'MEMORY.md', content: 'n', name: 'x' })).isError, true);
  await call('write_project_memory', { file: 'MEMORY.md', content: 'Ghi chú dự án.' });

  const listed = (await call('list_project_memory', {})).text;
  assert.match(listed, /Ghi chú dự án\./);
  assert.match(listed, /deploy\.md \| Deploy: Lịch deploy/);
  assert.match((await call('read_project_memory', { file: 'raw.md' })).text, /name: Raw/);
  assert.match((await call('delete_project_memory', { file: 'raw.md' })).text, /Đã xoá/);
  assert.doesNotMatch(await readFile(join(memoryDir(location), 'MEMORY.md'), 'utf8'), /raw\.md/);
  assert.equal((await call('read_project_memory', { file: '../x.md' })).isError, true);
  assert.match((await call('list_project_memory', {}, { workspaceId: null, metadata: {} })).text, /không có memory/);
});

test('settings: toggle project memory mặc định bật, ghi khoá này không mất khoá khác', async () => {
  const { createSettings } = await import('../server/library/settings.ts');
  const settings = createSettings(await mkdtemp(join(tmpdir(), 'utracode-settings-')));
  assert.equal(await settings.projectMemoryEnabled(), true);
  await settings.saveDisabledProviders(['codex']);
  await settings.saveProjectMemoryEnabled(false);
  assert.equal(await settings.projectMemoryEnabled(), false);
  assert.deepEqual(await settings.disabledProviders(), ['codex']);
  await settings.saveDisabledProviders([]);
  assert.equal(await settings.projectMemoryEnabled(), false);
});

test('RPC tab Memory: đọc/ghi/xoá theo workspace, toggle host, xem được cả khi tắt', async () => {
  const { registerMemoryRpc } = await import('../server/memory/rpc.ts');
  const { createSettings } = await import('../server/library/settings.ts');
  const handlers = new Map();
  const settings = createSettings(await mkdtemp(join(tmpdir(), 'utracode-settings-')));
  registerMemoryRpc({ handle: (rpc, handler) => handlers.set(rpc.name, handler) }, settings);
  const location = await project();
  const context = { paseo: fakePaseo({ ws: location.root }) };
  const call = (name, input) => handlers.get(name)(input, context);

  assert.deepEqual(await call('memory.settings.save', { enabled: false }), { enabled: false });
  assert.deepEqual(await call('memory.settings.get', {}), { enabled: false });
  assert.deepEqual(await call('memory.list', { workspaceId: 'ws' }), { dir: memoryDir(location), notes: null, topics: [] });
  await call('memory.topic.save', { workspaceId: 'ws', topic: { file: 'a.md', name: 'A', description: 'mô tả', metadata: { type: 'rule' }, body: 'thân' } });
  await call('memory.notes.save', { workspaceId: 'ws', notes: 'Ghi chú' });
  const listed = await call('memory.list', { workspaceId: 'ws' });
  assert.equal(listed.notes, 'Ghi chú');
  assert.deepEqual(listed.topics, [{ file: 'a.md', status: 'ok', name: 'A', description: 'mô tả', metadata: { type: 'rule' } }]);
  assert.deepEqual(await call('memory.read', { workspaceId: 'ws', file: 'a.md' }), {
    status: 'ok', file: 'a.md', name: 'A', description: 'mô tả', metadata: { type: 'rule' }, body: 'thân\n',
  });
  await assert.rejects(call('memory.read', { workspaceId: 'ws', file: 'MEMORY.md' }), /mục lục/);
  assert.deepEqual(await call('memory.topic.delete', { workspaceId: 'ws', file: 'a.md' }), { deleted: true });
  assert.deepEqual((await call('memory.list', { workspaceId: 'ws' })).topics, []);
  await assert.rejects(call('memory.list', { workspaceId: 'missing' }), /Không tìm thấy project/);
});

test('review M3: memory.md (khác hoa/thường) không dùng được như topic; trùng tên khác hoa/thường bị từ chối', async () => {
  const location = await project();
  await writeMemoryNotes(location, 'Ghi chú quý.');
  for (const name of ['memory.md', 'Memory.md', 'MEMORY.md']) {
    await assert.rejects(writeTopic(location, name, { meta: meta(), body: '' }), /mục lục/);
    await assert.rejects(deleteTopic(location, name), /mục lục/);
  }
  assert.equal((await readMemorySnapshot(location)).notes.content, 'Ghi chú quý.');
  await writeTopic(location, 'lint.md', { meta: meta(), body: 'x' });
  await assert.rejects(writeTopic(location, 'Lint.md', { meta: meta(), body: 'y' }), /khác hoa\/thường/);
});

test('review M4: nhiều tệp lạ trong thư mục không làm mất ghi chú hay topic', async () => {
  const location = await project();
  await writeMemoryNotes(location, 'Giữ ghi chú này.');
  await Promise.all(Array.from({ length: 600 }, (_, i) => writeFile(join(memoryDir(location), `aaa-${String(i).padStart(3, '0')}.txt`), '')));
  await writeTopic(location, 'zz.md', { meta: meta('ZZ', 'cuối danh sách'), body: 'x' });
  const snapshot = await readMemorySnapshot(location);
  assert.equal(snapshot.notes.content, 'Giữ ghi chú này.');
  assert.deepEqual(snapshot.topics.map((t) => t.file), ['zz.md']);
});

test('review M5: mục lục mới vượt giới hạn thì không đổi topic', async () => {
  const location = await project();
  await writeMemoryNotes(location, 'x'.repeat(64 * 1024 - 200));
  const before = await readMemoryFile(location, 'MEMORY.md');
  await assert.rejects(writeTopic(location, 'big.md', { meta: meta('B'.repeat(100), 'd'.repeat(290)), body: 'x' }), /MEMORY\.md sẽ dài/);
  await assert.rejects(readMemoryFile(location, 'big.md'), /Không có tệp/);
  assert.equal(await readMemoryFile(location, 'MEMORY.md'), before);
});

test('review M10: create từ chối ghi đè topic có sẵn; giới hạn số topic', async () => {
  const location = await project();
  await writeTopic(location, 'a.md', { meta: meta('A', 'cũ'), body: 'cũ' }, { create: true });
  await assert.rejects(writeTopic(location, 'a.md', { meta: meta('A', 'mới'), body: 'mới' }, { create: true }), /Đã có topic "a\.md"/);
  assert.match(await readMemoryFile(location, 'a.md'), /cũ/);
  await writeTopic(location, 'a.md', { meta: meta('A', 'mới'), body: 'mới' });
  assert.match(await readMemoryFile(location, 'a.md'), /mới/);

  for (let i = 1; i < 100; i++) await writeTopic(location, `t${String(i).padStart(3, '0')}.md`, { meta: meta(`T${i}`, 'd'), body: '' });
  await assert.rejects(writeTopic(location, 'one-more.md', { meta: meta(), body: '' }), /tối đa/);
  await writeTopic(location, 'a.md', { meta: meta('A', 'sửa vẫn được'), body: '' });
});

test('review M8: metadata giới hạn khi ghi và bị cắt trong prompt; danh sách topic có ngân sách byte', async () => {
  const location = await project();
  await assert.rejects(writeTopic(location, 'm.md', { meta: { ...meta(), metadata: { blob: 'x'.repeat(2000) } }, body: '' }), /tối đa 1024 byte/);
  const topics = Array.from({ length: 60 }, (_, i) => ({
    file: `t${i}.md`, status: 'ok', name: 'N'.repeat(120), description: 'D'.repeat(300), metadata: { note: 'm'.repeat(900) },
  }));
  const prompt = buildMemoryPrompt({ title: 'M', intro: 'i', dir: '/d', snapshot: { notes: null, topics } });
  const section = prompt.slice(prompt.indexOf('## Topic'), prompt.indexOf('## Cách dùng'));
  assert.ok(Buffer.byteLength(section) < 17 * 1024, `section ${Buffer.byteLength(section)} byte`);
  assert.doesNotMatch(prompt, /m{300}/);
  assert.match(prompt, /…và \d+ topic nữa/);
});

test('review vòng 2: thư mục quá nhiều mục báo lỗi; create kiểm tệp đích; xoá kiểm mục lục trước; metadata vòng chỉ hỏng topic đó', async () => {
  const crowded = await project();
  await writeTopic(crowded, 'zz.md', { meta: meta(), body: 'x' });
  await Promise.all(Array.from({ length: 5001 }, (_, i) => writeFile(join(memoryDir(crowded), `aaa-${i}.txt`), '')));
  await assert.rejects(readMemorySnapshot(crowded), /hơn 5000 mục/);
  await assert.rejects(writeTopic(crowded, 'zz.md', { meta: meta(), body: 'y' }, { create: true }), /hơn 5000 mục/);
  assert.match(await readMemoryFile(crowded, 'zz.md'), /\nx\n$/);

  const big = await project();
  await writeTopic(big, 'keep.md', { meta: meta(), body: 'giữ' });
  // MEMORY.md có sẵn đã vượt giới hạn (ghi tay): xoá topic phải báo lỗi trước khi đụng topic.
  await writeFile(join(memoryDir(big), 'MEMORY.md'), 'g'.repeat(64 * 1024));
  await assert.rejects(deleteTopic(big, 'keep.md'), /Không đọc được MEMORY\.md|vượt giới hạn/);
  assert.match(await readMemoryFile(big, 'keep.md'), /giữ/);

  const cyclic = await project();
  await writeTopic(cyclic, 'ok.md', { meta: meta(), body: 'x' });
  await writeFile(join(memoryDir(cyclic), 'loop.md'), '---\nname: L\ndescription: d\nmetadata: &a\n  self: *a\n---\nthân');
  const { topics } = await readMemorySnapshot(cyclic);
  assert.deepEqual(topics.map((t) => [t.file, t.status]), [['loop.md', 'invalid'], ['ok.md', 'ok']]);
});
