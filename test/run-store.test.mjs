import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, open, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { defaultDataDir, readContained } from '../server/library/files.ts';
import {
  appendStep,
  createRun,
  listRuns,
  markInterruptedRuns,
  pruneRuns,
  readResult,
  readRun,
  readSteps,
  runsRoot,
  updateRun,
  writeResult,
} from '../server/workflow/run-store.ts';

const input = (runId) => ({ runId, workflow: 'review', sourceHash: 'h', callerId: 'c1', workspaceId: 'w1' });
const big = { maxAgeMs: 1e15, maxRuns: 1e6, maxBytes: 1e15 };
const fresh = () => mkdtemp(join(tmpdir(), 'run-store-'));
// Ghi trực tiếp run.json để giả lập run cũ (updateRun luôn đặt updatedAt = now).
const patchMeta = async (dir, runId, patch) => {
  const path = join(runsRoot(dir), runId, 'run.json');
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ...patch }));
};

test('mặc định dùng thư mục dữ liệu của plugin', () => {
  assert.equal(runsRoot(), join(defaultDataDir(), 'runs'));
});

test('ghi/đọc vòng tròn run.json, steps.jsonl, result.json', async () => {
  const dir = await fresh();
  const meta = await createRun(input('r1'), dir);
  assert.equal(meta.status, 'running');
  assert.deepEqual((await readRun('r1', dir)).callerId, 'c1');

  await appendStep('r1', { key: 'a', result: { x: 1 }, inputTokens: 3 }, dir);
  await appendStep('r1', { key: 'b', result: 'ok' }, dir);
  assert.deepEqual((await readSteps('r1', dir)).map((s) => s.key), ['a', 'b']);
  // dòng cuối ghi dở bị bỏ qua
  await writeFile(join(runsRoot(dir), 'r1', 'steps.jsonl'), '{"key":"a","result":1}\n{"key":"b","res', 'utf8');
  assert.deepEqual((await readSteps('r1', dir)).map((s) => s.key), ['a']);

  assert.equal(await readResult('r1', dir), undefined);
  await writeResult('r1', { out: [1, 2] }, dir);
  assert.deepEqual(await readResult('r1', dir), { value: { out: [1, 2] } });

  const done = await updateRun('r1', { status: 'done', agents: 2 }, dir);
  assert.equal(done.status, 'done');
  assert.ok(done.endedAt);
  assert.equal(done.startedAt, meta.startedAt);
  assert.equal((await stat(join(runsRoot(dir), 'r1', 'run.json'))).mode & 0o777, 0o600);
  assert.equal((await stat(join(runsRoot(dir), 'r1'))).mode & 0o777, 0o700);
  assert.equal(await readRun('missing', dir), undefined);
  assert.equal(await updateRun('missing', { status: 'done' }, dir), undefined);
  assert.equal((await listRuns(dir)).length, 1);
});

test('từ chối runId và kết quả quá lớn', async () => {
  const dir = await fresh();
  await assert.rejects(createRun(input('../x'), dir), /runId/);
  await createRun(input('r1'), dir);
  await assert.rejects(writeResult('r1', 'x'.repeat(8 * 1024 * 1024 + 1), dir), /giới hạn/);
});

test('dọn theo tuổi, bỏ qua run đang chạy', async () => {
  const dir = await fresh();
  for (const id of ['old', 'young', 'oldrunning']) await createRun(input(id), dir);
  await updateRun('old', { status: 'done' }, dir);
  await updateRun('young', { status: 'done' }, dir);
  const stale = Date.now() - 8 * 86400000;
  await patchMeta(dir, 'old', { updatedAt: stale });
  await patchMeta(dir, 'oldrunning', { updatedAt: stale });
  const removed = await pruneRuns({ ...big, maxAgeMs: 7 * 86400000 }, dir);
  assert.deepEqual(removed, ['old']);
  assert.deepEqual((await listRuns(dir)).map((m) => m.runId).sort(), ['oldrunning', 'young']);
});

test('dọn theo số lượng, xoá cũ nhất trước, giữ run đang chạy', async () => {
  const dir = await fresh();
  for (let i = 0; i < 5; i++) await createRun(input(`r${i}`), dir);
  for (let i = 0; i < 5; i++) {
    await patchMeta(dir, `r${i}`, { status: i === 0 ? 'running' : 'done', updatedAt: 1_000_000 + i });
  }
  // r0 cũ nhất nhưng đang chạy → giữ; xoá r1, r2
  const removed = await pruneRuns({ ...big, maxRuns: 3 }, dir, 1_000_100);
  assert.deepEqual(removed.sort(), ['r1', 'r2']);
  assert.deepEqual((await listRuns(dir)).map((m) => m.runId).sort(), ['r0', 'r3', 'r4']);
});

test('dọn theo dung lượng', async () => {
  const dir = await fresh();
  for (let i = 0; i < 4; i++) await createRun(input(`r${i}`), dir);
  for (let i = 0; i < 4; i++) {
    await writeFile(join(runsRoot(dir), `r${i}`, 'blob'), Buffer.alloc(10_000));
    await patchMeta(dir, `r${i}`, { status: i === 3 ? 'running' : 'done', updatedAt: 1_000_000 + i });
  }
  // mỗi run ~10 KB; giới hạn 25 KB → xoá r0, r1; run running r3 luôn giữ
  assert.deepEqual(await pruneRuns({ ...big, maxBytes: 25_000 }, dir, 1_000_100), ['r0', 'r1']);
  assert.deepEqual((await listRuns(dir)).map((m) => m.runId).sort(), ['r2', 'r3']);
  // giới hạn quá nhỏ vẫn không xoá run đang chạy
  assert.deepEqual(await pruneRuns({ ...big, maxBytes: 1 }, dir, 1_000_100), ['r2']);
  assert.equal((await listRuns(dir))[0].runId, 'r3');
});

test('createRun dọn trước khi tạo', async () => {
  const dir = await fresh();
  await createRun(input('a'), dir);
  await updateRun('a', { status: 'done' }, dir);
  await createRun(input('b'), dir, { ...big, maxRuns: 0 });
  assert.deepEqual((await listRuns(dir)).map((m) => m.runId), ['b']);
});

test('markInterruptedRuns đổi running → interrupted', async () => {
  const dir = await fresh();
  await createRun(input('a'), dir);
  await createRun(input('b'), dir);
  await updateRun('b', { status: 'done' }, dir);
  assert.deepEqual(await markInterruptedRuns(dir), ['a']);
  const a = await readRun('a', dir);
  assert.equal(a.status, 'interrupted');
  assert.ok(a.endedAt);
  assert.equal((await readRun('b', dir)).status, 'done');
  assert.deepEqual(await markInterruptedRuns(dir), []);
});

test('chặn liên kết tượng trưng', async () => {
  const dir = await fresh();
  const outside = await fresh();
  await mkdir(runsRoot(dir), { recursive: true });
  await writeFile(join(outside, 'secret'), 'S');
  await writeFile(join(outside, 'run.json'), '{}');
  // thư mục run là symlink
  await symlink(outside, join(runsRoot(dir), 'evil'));
  await assert.rejects(createRun(input('evil'), dir), /liên kết/);
  await assert.rejects(readRun('evil', dir), /liên kết/);
  // tệp bên trong run là symlink
  await createRun(input('r1'), dir);
  await symlink(join(outside, 'secret'), join(runsRoot(dir), 'r1', 'steps.jsonl'));
  await assert.rejects(appendStep('r1', { key: 'a', result: 1 }, dir));
  await assert.rejects(readSteps('r1', dir));
  assert.equal(await readFile(join(outside, 'secret'), 'utf8'), 'S');
  // dọn chỉ xoá chính liên kết, không đụng đích
  await pruneRuns({ ...big, maxRuns: 0 }, dir);
  assert.equal(await readFile(join(outside, 'secret'), 'utf8'), 'S');
  await rm(outside, { recursive: true, force: true });
});

test('appendStep đồng thời giữ tổng steps.jsonl trong 32 MiB', async (t) => {
  const dir = await fresh();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runId = 'step-cap';
  await createRun(input(runId), dir);
  const path = join(runsRoot(dir), runId, 'steps.jsonl');
  const limit = 32 * 1024 * 1024;
  const candidates = ['a', 'b', 'c', 'd'].map((key) => ({ key, result: '🧪' }));
  const lineBytes = Buffer.byteLength(JSON.stringify(candidates[0]) + '\n');
  await writeFile(path, '');
  await truncate(path, limit - lineBytes);

  const results = await Promise.allSettled(candidates.map((step) => appendStep(runId, step, dir)));
  const accepted = results.flatMap((result, index) => result.status === 'fulfilled' ? [candidates[index]] : []);
  assert.equal(accepted.length, 1);
  for (const result of results) {
    if (result.status === 'rejected') assert.match(result.reason.message, /giới hạn 32768 KiB/);
  }
  assert.equal((await stat(path)).size, limit);
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(lineBytes), 0, lineBytes, limit - lineBytes);
    assert.equal(bytesRead, lineBytes);
    assert.equal(buffer.toString('utf8'), JSON.stringify(accepted[0]) + '\n');
  } finally {
    await file.close();
  }
});

test('updateRun đồng thời giữ các trường cập nhật độc lập', async (t) => {
  const dir = await fresh();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runId = 'parallel-update';
  const original = await createRun(input(runId), dir);
  const patches = [{ status: 'done' }, { agents: 2 }, { inputTokens: 17 }, { outputTokens: 29 }];
  await Promise.all(patches.map((patch) => updateRun(runId, patch, dir)));

  const final = await readRun(runId, dir);
  assert.deepEqual(final, {
    ...original, ...Object.assign({}, ...patches), endedAt: final.endedAt, updatedAt: final.updatedAt,
  });
  assert.ok(final.endedAt >= original.startedAt);
  assert.ok(final.updatedAt >= final.endedAt);
});

test('readContained đọc đến EOF và áp cap khi tệp tăng sau stat', async (t) => {
  const dir = await fresh();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const limit = 4 * 1024;
  const path = join(dir, 'growing');
  await writeFile(path, 'a');
  const file = await open(path);
  const prototype = Object.getPrototypeOf(file);
  await file.close();
  const originalStat = prototype.stat;
  let extraBytes = limit - 1;
  const statMock = t.mock.method(prototype, 'stat', async function (...args) {
    const info = await originalStat.apply(this, args);
    await appendFile(path, 'b'.repeat(extraBytes));
    return info;
  });

  assert.equal(await readContained(dir, ['growing'], limit), 'a' + 'b'.repeat(limit - 1));
  await writeFile(path, 'a');
  extraBytes = limit;
  await assert.rejects(readContained(dir, ['growing'], limit), /giới hạn 4 KiB/);
  assert.equal(statMock.mock.callCount(), 2);
});
