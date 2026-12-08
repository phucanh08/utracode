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
