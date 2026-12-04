import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parseAgentFile } from '../server/library/agent-file.ts';
import { containedPath, defaultDataDir, maxFileBytes, readContained, writeContained } from '../server/library/files.ts';
import { createLibrary, registerLibraryRpc } from '../server/library/index.ts';
import { loadWorkflow } from '../server/workflow/source.ts';
import { agentProfiles } from '../shared/profiles.ts';
import { paseoHome } from './isolate-home.mjs';

const script = (name) =>
  `export const meta = { name: ${JSON.stringify(name)}, description: "Fixture", phases: [] };\nreturn 1;\n`;
const agent = (fields = {}) => ({
  id: 'data-analyst',
  name: 'Data Analyst',
  notes: 'Phân tích dữ liệu.',
  mode: 'default',
  tools: [],
  disallowedTools: ['Write', 'Edit'],
  systemPrompt: '# Analyst\n\n---\n\nĐọc dữ liệu: "a", b.\n',
  ...fields,
});
const guide = (fields = {}) => ({
  kind: 'guide',
  id: 'triage',
  description: 'Phân loại: "issue" mới.',
  agent: 'explorer',
  team: [{ agent: 'verifier', role: 'Kiểm chứng', when: 'có finding' }],
  content: '# Triage\n\n1. Đọc issue.\n',
  ...fields,
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'utracode-library-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dataDir = join(directory, 'data');
  const cwd = join(directory, 'repo');
  await mkdir(join(cwd, '.utracode', 'workflows'), { recursive: true });
  return { directory, dataDir, cwd, library: createLibrary({ dataDir }) };
}

async function writeRepoAgent(cwd, id, mode, body = 'Repo prompt.') {
  await mkdir(join(cwd, '.utracode', 'agents', id), { recursive: true });
  await writeFile(
    join(cwd, '.utracode', 'agents', id, 'AGENT.md'),
    `---\nname: ${id}\ndescription: Repo agent\nmode: ${mode}\n---\n\n${body}\n`,
  );
}

test('plugin data lives under the daemon home', () => {
  assert.equal(defaultDataDir(), join(paseoHome, 'plugin-data', 'utracode'));
});

test('contained paths reject traversal, absolute targets and the root itself', () => {
  const root = join(tmpdir(), 'utracode-root');
  assert.equal(containedPath(root, 'agents', 'a', 'AGENT.md'), join(root, 'agents', 'a', 'AGENT.md'));
  for (const segments of [['..', 'x'], ['agents', '..', '..', 'x'], ['/etc/passwd'], ['workflows/../../x'], []]) {
    assert.throws(() => containedPath(root, ...segments), /nằm ngoài/);
  }
});

test('file access refuses symlinks, oversized content and silent overwrite', async (t) => {
  const { directory, dataDir } = await fixture(t);
  const secret = join(directory, 'secret.md');
  await writeFile(secret, 'secret');
  await mkdir(join(dataDir, 'workflows'), { recursive: true });
  await symlink(secret, join(dataDir, 'workflows', 'leak.md'));
  await assert.rejects(readContained(dataDir, ['workflows', 'leak.md']), /liên kết tượng trưng/);

  const outside = join(directory, 'outside');
  await mkdir(outside);
  await symlink(outside, join(dataDir, 'agents'));
  await assert.rejects(writeContained(dataDir, ['agents', 'x', 'AGENT.md'], 'x', true), /liên kết tượng trưng/);
  assert.deepEqual(await readdir(outside), []);

  await assert.rejects(writeContained(dataDir, ['workflows', 'big.md'], 'x'.repeat(maxFileBytes + 1), true), /vượt giới hạn/);
  await writeFile(join(dataDir, 'workflows', 'huge.md'), 'x'.repeat(maxFileBytes + 1));
  await assert.rejects(readContained(dataDir, ['workflows', 'huge.md']), /vượt giới hạn/);

  await writeContained(dataDir, ['workflows', 'a.md'], 'one', false);
  await assert.rejects(writeContained(dataDir, ['workflows', 'a.md'], 'two', false), /Đã có bản tuỳ chỉnh/);
  assert.equal(await readContained(dataDir, ['workflows', 'a.md']), 'one');
  await writeContained(dataDir, ['workflows', 'a.md'], 'two', true);
  assert.equal(await readContained(dataDir, ['workflows', 'a.md']), 'two');
  assert.deepEqual((await readdir(join(dataDir, 'workflows'))).filter((name) => name.endsWith('.tmp')), []);
  assert.equal(await readContained(dataDir, ['workflows', 'missing.md']), undefined);
});

test('bundled AGENT.md files parse to the generated profiles', async () => {
  assert.equal(Object.keys(agentProfiles).length, 11);
  const defaults = {
    explorer: ['claude', 'claude-haiku-5-5', 'low'],
    verifier: ['codex', 'gpt-6.2-sol', 'medium'],
    'code-reviewer': ['claude', 'claude-opus-5-5', 'high'],
    planner: ['claude', 'claude-opus-5-5', 'high'],
  };
  for (const profile of Object.values(agentProfiles)) {
    const source = await readFile(new URL(`../.utracode/agents/${profile.id}/AGENT.md`, import.meta.url), 'utf8');
    const { systemPrompt, ...parsed } = parseAgentFile(profile.id, source);
    const { systemPrompt: expected, ...rest } = profile;
    assert.deepEqual(parsed, rest);
    assert.deepEqual([parsed.provider, parsed.model, parsed.effort],
      defaults[profile.id] ?? ['claude', 'claude-sonnet-5-5', 'medium']);
    // Only WorkFlow Maker gets the workflow template inserted when profiles are generated.
    if (profile.id === 'workflow-maker') assert.ok(expected.startsWith(systemPrompt.split('\n\n## Giới hạn công cụ')[0]));
    else assert.equal(systemPrompt, expected);
  }
});

test('agents: create, read, update and delete a custom definition', async (t) => {
  const { library: { agents }, dataDir } = await fixture(t);
  const bundledCount = Object.keys(agentProfiles).length;
  assert.equal((await agents.list()).length, bundledCount);
  assert.ok((await agents.list()).every(({ source, layers }) => source === 'bundled' && layers.length === 1));
  assert.equal(await agents.resolve('data-analyst'), undefined);

  const saved = await agents.save(agent(), false);
  assert.deepEqual(saved, { ...agent(), systemPrompt: agent().systemPrompt.trim(), source: 'custom', layers: ['custom'] });
  assert.match(await readFile(join(dataDir, 'agents', 'data-analyst', 'AGENT.md'), 'utf8'), /^---\nname: data-analyst\n/);
  assert.equal((await agents.list()).length, bundledCount + 1);
  assert.deepEqual(await agents.resolve('data-analyst'), { ...agent(), systemPrompt: agent().systemPrompt.trim() });

  await assert.rejects(agents.save(agent({ name: 'Other' }), false), /Đã có bản tuỳ chỉnh/);
  assert.equal((await agents.save(agent({ name: 'Other', mode: 'bypass' }), true)).name, 'Other');
  assert.equal((await agents.get('data-analyst')).mode, 'bypass');

  assert.equal(await agents.remove('data-analyst'), true);
  assert.equal(await agents.remove('data-analyst'), false);
  await assert.rejects(agents.get('data-analyst'), /Không có agent/);
  assert.deepEqual(await readdir(join(dataDir, 'agents')), []);
});

test('agents: custom model defaults survive save, reload and clearing', async (t) => {
  const { library: { agents }, dataDir } = await fixture(t);
  const input = agent({ provider: 'codex', model: 'codex/gpt-6.2-sol', effort: 'medium' });
  const saved = await agents.save(input, false);
  assert.equal(saved.provider, input.provider);
  assert.equal(saved.model, input.model);
  assert.equal(saved.effort, input.effort);
  assert.deepEqual(await createLibrary({ dataDir }).agents.resolve(input.id), {
    ...input, systemPrompt: input.systemPrompt.trim(),
  });
  const cleared = await agents.save(agent(), true);
  for (const field of ['provider', 'model', 'effort']) assert.equal(cleared[field], undefined);
});

test('agents: a custom definition overrides the bundled one until it is removed', async (t) => {
  const { library: { agents } } = await fixture(t);
  await agents.save(agent({ id: 'explorer', name: 'My Explorer' }), false);
  const entry = (await agents.list()).find(({ id }) => id === 'explorer');
  assert.deepEqual([entry.name, entry.source, entry.layers], ['My Explorer', 'custom', ['custom', 'bundled']]);
  assert.equal((await agents.hostDefinitions()).find(({ id }) => id === 'explorer').name, 'My Explorer');

  assert.equal(await agents.remove('explorer'), true);
  const restored = await agents.get('explorer');
  assert.deepEqual([restored.name, restored.source, restored.layers], [agentProfiles.explorer.name, 'bundled', ['bundled']]);
});

test('agents: invalid input never reaches the filesystem', async (t) => {
  const { library: { agents }, dataDir } = await fixture(t);
  for (const id of ['../escape', 'a/b', 'A', '', 'a'.repeat(65), '.', 'x..y']) {
    await assert.rejects(agents.save(agent({ id }), true));
    assert.equal(await agents.resolve(id), undefined);
    await assert.rejects(async () => agents.remove(id));
  }
  for (const id of ['worker', 'references']) await assert.rejects(agents.save(agent({ id }), true), /dùng riêng/);
  await assert.rejects(agents.save(agent({ mode: 'root' }), true));
  await assert.rejects(agents.save(agent({ systemPrompt: '   ' }), true));
  await assert.rejects(agents.save(agent({ systemPrompt: 'x'.repeat(maxFileBytes + 1) }), true));
  await assert.rejects(agents.save(agent({ disallowedTools: [''] }), true));
  await assert.rejects(readdir(dataDir), { code: 'ENOENT' });
});

test('agents: repo wins over custom and bundled, but cannot grant bypass', async (t) => {
  const { library: { agents }, cwd, dataDir } = await fixture(t);
  await agents.save(agent({ id: 'explorer', name: 'Host Explorer' }), false);
  await writeRepoAgent(cwd, 'explorer', 'auto');
  await writeRepoAgent(cwd, 'worker', 'auto');
  await writeRepoAgent(cwd, 'unsafe', 'bypass');

  const resolved = await agents.get('explorer', cwd);
  assert.deepEqual([resolved.name, resolved.source, resolved.layers], ['explorer', 'repo', ['repo', 'custom', 'bundled']]);
  assert.equal((await agents.resolve('explorer')).name, 'Host Explorer');
  assert.equal(await agents.resolve('worker', cwd), undefined);
  await assert.rejects(agents.resolve('unsafe', cwd), /không được dùng mode bypass/);

  const listed = await agents.list(cwd);
  assert.equal(listed.find(({ id }) => id === 'explorer').source, 'repo');
  assert.match(listed.find(({ id }) => id === 'unsafe').error, /bypass/);
  assert.equal(listed.some(({ id }) => id === 'worker'), false);
  assert.equal((await agents.list()).find(({ id }) => id === 'explorer').source, 'custom');

  // A broken custom file is reported, blocks its own use and falls back to bundled for host profiles.
  await writeFile(join(dataDir, 'agents', 'explorer', 'AGENT.md'), 'no metadata');
  // The valid repo layer still wins: a shadowed broken layer is only recorded, never fatal.
  assert.equal((await agents.resolve('explorer', cwd)).name, 'explorer');
  assert.deepEqual((await agents.get('explorer', cwd)).layers, ['repo', 'custom', 'bundled']);
  assert.match((await agents.list()).find(({ id }) => id === 'explorer').error, /YAML metadata/);
  await assert.rejects(agents.resolve('explorer'), /YAML metadata/);
  assert.equal((await agents.hostDefinitions()).find(({ id }) => id === 'explorer').name, agentProfiles.explorer.name);
});

test('workflows: guide CRUD keeps metadata and body, and checks agents', async (t) => {
  const { library: { workflows, agents }, dataDir } = await fixture(t);
  const bundled = await workflows.list();
  assert.ok(bundled.some(({ id, kind }) => id === 'code-review' && kind === 'guide'));
  assert.ok(bundled.some(({ id, kind }) => id === 'review-verify' && kind === 'script'));

  await assert.rejects(workflows.save(guide({ agent: 'ghost' }), false), /Agent "ghost" không tồn tại/);
  await assert.rejects(workflows.save(guide({ team: [{ agent: 'ghost', role: 'r', when: 'w' }] }), false), /ghost/);
  await agents.save(agent(), false);
  const saved = await workflows.save(guide({ agent: 'data-analyst' }), false);
  assert.deepEqual(saved, {
    ...guide({ agent: 'data-analyst' }), content: guide().content.trim(), source: 'custom', layers: ['custom'],
  });
  const file = await readFile(join(dataDir, 'workflows', 'triage.md'), 'utf8');
  assert.match(file, /^---\ndescription: /);
  assert.ok(file.endsWith('# Triage\n\n1. Đọc issue.\n'));
  assert.deepEqual((await workflows.guide('triage')).team, guide().team);
  assert.ok((await workflows.guides()).some(({ id }) => id === 'triage'));

  await assert.rejects(workflows.save(guide(), false), /Đã có bản tuỳ chỉnh/);
  const updated = await workflows.save(guide({ team: [], agent: 'worker', description: 'Mới' }), true);
  assert.deepEqual([updated.team, updated.agent, updated.description], [[], 'worker', 'Mới']);

  assert.equal(await workflows.remove('guide', 'triage'), true);
  assert.equal(await workflows.remove('guide', 'triage'), false);
  assert.equal(await workflows.guide('triage'), undefined);
});

test('workflows: custom entries override bundled ones and removal restores the default', async (t) => {
  const { library: { workflows } } = await fixture(t);
  const original = await workflows.get('guide', 'code-review');
  assert.deepEqual([original.source, original.layers], ['bundled', ['bundled']]);
  assert.doesNotMatch(original.content, /^---/);

  await workflows.save(guide({ id: 'code-review', content: 'Quy trình riêng.' }), false);
  await workflows.save({ kind: 'script', id: 'review-verify', content: script('Bản riêng') }, false);
  const listed = await workflows.list();
  for (const [kind, id] of [['guide', 'code-review'], ['script', 'review-verify']]) {
    const entry = listed.find((item) => item.kind === kind && item.id === id);
    assert.deepEqual([entry.source, entry.layers], ['custom', ['custom', 'bundled']]);
  }
  assert.match((await workflows.guide('code-review')).content, /Quy trình riêng\./);
  assert.equal((await workflows.scripts()).find(({ id }) => id === 'review-verify').name, 'Bản riêng');

  assert.equal(await workflows.remove('guide', 'code-review'), true);
  assert.equal(await workflows.remove('script', 'review-verify'), true);
  assert.equal((await workflows.get('guide', 'code-review')).content, original.content);
  assert.equal((await workflows.get('script', 'review-verify')).source, 'bundled');
});

test('workflows: scripts are validated with the meta validator and ids stay inside the store', async (t) => {
  const { library: { workflows }, dataDir } = await fixture(t);
  for (const content of [
    'return 1;',
    'export const meta = { name: "x" };',
    'export const meta = { name: "x", description: "y", phases: [] };\nawait import("node:fs");',
    'export const meta = { name: "x", description: "y", phases: [] };\nreturn (',
  ]) {
    await assert.rejects(workflows.save({ kind: 'script', id: 'broken', content }, false), /Workflow không hợp lệ/);
  }
  for (const id of ['../escape', 'a/b', 'Upper', '', 'x.workflow']) {
    await assert.rejects(workflows.save({ kind: 'script', id, content: script('x') }, true));
    await assert.rejects(workflows.save(guide({ id }), true));
    await assert.rejects(async () => workflows.remove('script', id));
    assert.equal(await workflows.customScript(id), undefined);
    assert.equal(await workflows.guide(id), undefined);
  }
  await assert.rejects(workflows.save({ kind: 'script', id: 'big', content: script('x') + '/'.repeat(maxFileBytes) }, true));
  await assert.rejects(readdir(dataDir), { code: 'ENOENT' });

  const saved = await workflows.save({ kind: 'script', id: 'nightly', content: script('Nightly') }, false);
  assert.deepEqual([saved.name, saved.description, saved.source], ['Nightly', 'Fixture', 'custom']);
  assert.equal(saved.content, script('Nightly'));
});

test('workflows: layers resolve as repo, then custom, then bundled', async (t) => {
  const { library: { workflows }, cwd, dataDir } = await fixture(t);
  const customScript = workflows.customScript;
  await workflows.save({ kind: 'script', id: 'review-verify', content: script('Custom') }, false);
  await workflows.save({ kind: 'script', id: 'nightly', content: script('Custom nightly') }, false);

  assert.equal((await loadWorkflow(cwd, { name: 'review-verify' }, customScript)).meta.name, 'Custom');
  assert.equal((await loadWorkflow(cwd, { name: 'utracode:nightly' }, customScript)).meta.name, 'Custom nightly');
  assert.notEqual((await loadWorkflow(cwd, { name: 'review-verify' })).meta.name, 'Custom');

  await writeFile(join(cwd, '.utracode', 'workflows', 'review-verify.workflow.js'), script('Repo'));
  await writeFile(join(cwd, '.utracode', 'workflows', 'triage.md'), '---\ndescription: Repo triage\nagent: explorer\n---\n\nRepo body.\n');
  await writeFile(join(cwd, '.utracode', 'workflows', 'broken.md'), 'no metadata');
  assert.equal((await loadWorkflow(cwd, { name: 'review-verify' }, customScript)).meta.name, 'Repo');
  assert.equal((await loadWorkflow(cwd, { name: 'utracode:review-verify' }, customScript)).meta.name, 'Custom');
  await assert.rejects(loadWorkflow(cwd, { name: 'unknown' }, customScript), /Không tìm thấy workflow/);

  const listed = await workflows.list(cwd);
  const find = (kind, id) => listed.find((item) => item.kind === kind && item.id === id);
  assert.deepEqual(find('script', 'review-verify').layers, ['repo', 'custom', 'bundled']);
  assert.deepEqual([find('guide', 'triage').source, find('guide', 'triage').description], ['repo', 'Repo triage']);
  // Plain Markdown notes in the repo folder are not workflows. Broken metadata is still reported.
  assert.equal(find('guide', 'broken'), undefined);
  await writeFile(join(cwd, '.utracode', 'workflows', 'broken.md'), '---\ndescription: Missing agent\n---\n\nBody.\n');
  assert.match((await workflows.list(cwd)).find(({ id }) => id === 'broken').error, /agent/);
  assert.equal((await workflows.list()).some(({ id }) => id === 'triage'), false);
  assert.equal(await workflows.repoGuidePath(cwd, 'triage'), '.utracode/workflows/triage.md');
  assert.equal(await workflows.repoGuidePath(cwd, 'code-review'), undefined);
  assert.equal((await workflows.get('guide', 'triage', cwd)).content, 'Repo body.');

  // A broken custom file is listed with its error and stops explicit use instead of silently falling back.
  await writeFile(join(dataDir, 'workflows', 'code-review.md'), 'no metadata');
  assert.match((await workflows.list()).find(({ id }) => id === 'code-review').error, /YAML metadata/);
  await assert.rejects(workflows.guide('code-review'), /YAML metadata/);
  assert.ok((await workflows.guides()).some(({ id }) => id === 'code-review'));
  // A broken host script does not stop the valid repo script with the same ID.
  await writeFile(join(dataDir, 'workflows', 'review-verify.workflow.js'), 'return (');
  assert.equal((await workflows.get('script', 'review-verify', cwd)).source, 'repo');
  await assert.rejects(workflows.get('script', 'review-verify'), /Unexpected token|SyntaxError/);
});

test('RPC handlers validate through the library and read the repo layer only for a chosen workspace', async (t) => {
  const { library, cwd } = await fixture(t);
  await writeRepoAgent(cwd, 'repo-agent', 'auto');
  const handlers = new Map();
  registerLibraryRpc({ handle: (contract, handler) => void handlers.set(contract.name, { contract, handler }) }, library);
  assert.deepEqual([...handlers.keys()].sort(), [
    'agents.definitions', 'agents.delete', 'agents.get', 'agents.list', 'agents.save',
    'providers.get', 'providers.save', 'workflows.delete', 'workflows.get', 'workflows.list', 'workflows.save',
  ]);
  const paseo = { workspaces: { ref: (id) => ({
    refresh: async () => (id === 'known' ? { workspaceDirectory: cwd } : null),
  }) } };
  const call = async (name, input) => {
    const { contract, handler } = handlers.get(name);
    return contract.output.parse(await handler(contract.input.parse(input), { paseo }));
  };

  assert.equal((await call('agents.list', {})).agents.some(({ id }) => id === 'repo-agent'), false);
  assert.equal((await call('agents.list', { workspaceId: 'known' })).agents.find(({ id }) => id === 'repo-agent').source, 'repo');
  await assert.rejects(call('agents.list', { workspaceId: 'missing' }), /Không tìm thấy workspace/);
  await assert.rejects(call('agents.get', { id: '../escape' }));
  await assert.rejects(call('workflows.delete', { kind: 'guide', id: '../../etc/passwd' }));

  assert.equal((await call('agents.save', { agent: agent(), overwrite: false })).source, 'custom');
  assert.ok((await call('agents.definitions', {})).definitions.some(({ id }) => id === 'data-analyst'));
  assert.equal((await call('workflows.save', { workflow: guide({ agent: 'data-analyst' }), overwrite: false })).id, 'triage');
  assert.equal((await call('workflows.get', { kind: 'guide', id: 'triage' })).agent, 'data-analyst');
  assert.deepEqual(await call('workflows.delete', { kind: 'guide', id: 'triage' }), { deleted: true });
  assert.deepEqual(await call('agents.delete', { id: 'data-analyst' }), { deleted: true });
});

test('agents: saving an AGENT.md with conflicting model and provider preserves the existing file', async (t) => {
  const { library: { agents }, dataDir } = await fixture(t);
  const input = agent({ provider: 'codex', model: 'codex/gpt-6.2-sol', effort: 'medium' });
  await agents.save(input, false);
  const path = join(dataDir, 'agents', input.id, 'AGENT.md');
  const existing = await readFile(path, 'utf8');

  await assert.rejects(
    agents.save({ ...input, model: 'claude/claude-haiku-5-5' }, true),
    (error) => {
      assert.deepEqual(error.issues?.map(({ path }) => path), [['model']]);
      assert.match(error.issues[0].message, /Provider "codex" mâu thuẫn với tiền tố "claude"/);
      return true;
    },
  );
  assert.equal(await readFile(path, 'utf8'), existing);
});

async function writeReference(root, id, path, text) {
  const file = join(root, 'agents', id, 'references', path);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, text);
}

test('agent references: bundled, host and repo layers are read in that precedence order', async (t) => {
  const { library: { agents }, dataDir, cwd } = await fixture(t);
  const bundledTemplate = await readFile(
    new URL('../.utracode/agents/workflow-maker/references/workflow-template.md', import.meta.url), 'utf8');

  // Bản đi kèm (đóng gói bởi sync-agents).
  const bundled = await agents.references('workflow-maker', cwd);
  assert.deepEqual(bundled, { source: 'bundled', files: ['workflow-template.md'] });
  assert.equal((await agents.readReference('workflow-maker', 'workflow-template.md', cwd)).text, bundledTemplate);
  assert.equal(await agents.references('explorer', cwd), undefined);
  assert.equal(await agents.readReference('explorer', 'x.md', cwd), undefined);

  // Bản tuỳ chỉnh trên host che bản đi kèm, gồm cả thư mục con.
  await writeReference(dataDir, 'workflow-maker', 'host.md', 'từ host');
  await writeReference(dataDir, 'workflow-maker', 'sub/deep.md', 'sâu');
  assert.deepEqual(await agents.references('workflow-maker', cwd), { source: 'custom', files: ['host.md', 'sub/deep.md'] });
  assert.equal((await agents.readReference('workflow-maker', 'sub/deep.md', cwd)).text, 'sâu');
  assert.equal(await agents.readReference('workflow-maker', 'workflow-template.md', cwd), undefined);

  // Repo thắng host. Agent chỉ có references ở host vẫn đọc được khi repo không có.
  await writeReference(join(cwd, '.utracode'), 'workflow-maker', 'repo.md', 'từ repo');
  assert.deepEqual(await agents.references('workflow-maker', cwd), { source: 'repo', files: ['repo.md'] });
  assert.equal((await agents.readReference('workflow-maker', 'repo.md', cwd)).text, 'từ repo');
  assert.equal((await agents.references('workflow-maker', join(cwd, 'other')))?.source, 'custom');

  // Agent của repo hoàn toàn mới, không có bản đi kèm.
  await writeRepoAgent(cwd, 'repo-only', 'auto');
  await writeReference(join(cwd, '.utracode'), 'repo-only', 'guide.md', 'hướng dẫn');
  assert.deepEqual((await agents.readReference('repo-only', 'guide.md', cwd)).source, 'repo');
});

test('agent references: traversal, absolute paths, bad ids and symlinks are rejected', async (t) => {
  const { library: { agents }, directory, cwd } = await fixture(t);
  const repoRoot = join(cwd, '.utracode');
  await writeRepoAgent(cwd, 'sec', 'auto');
  await writeFile(join(directory, 'secret.txt'), 'bí mật');
  await writeFile(join(repoRoot, 'agents', 'sec', 'AGENT.md.bak'), 'ngoài references');
  await writeReference(repoRoot, 'sec', 'ok.md', 'ổn');

  for (const path of ['../AGENT.md', '../../sec/AGENT.md', 'a/../../AGENT.md', '/etc/passwd', './ok.md', 'sub//ok.md', 'ok.md/', '', 'a\\..\\b', 'ok\u0000.md']) {
    await assert.rejects(agents.readReference('sec', path, cwd), /không hợp lệ/, JSON.stringify(path));
  }
  await assert.rejects(agents.references('../sec', cwd), /ID agent không hợp lệ/);
  await assert.rejects(agents.references('references', cwd), /ID agent không hợp lệ/);
  await assert.rejects(agents.readReference('worker', 'x.md', cwd), /ID agent không hợp lệ/);

  // Liên kết tượng trưng tới tệp: bị chặn khi đọc và không xuất hiện trong danh sách.
  const references = join(repoRoot, 'agents', 'sec', 'references');
  await symlink(join(directory, 'secret.txt'), join(references, 'link.md'));
  await assert.rejects(agents.readReference('sec', 'link.md', cwd), /liên kết tượng trưng/);
  assert.deepEqual((await agents.references('sec', cwd)).files, ['ok.md']);

  // Liên kết tới thư mục nằm ngoài, và thư mục references/ chính nó là liên kết.
  await mkdir(join(directory, 'outside'));
  await writeFile(join(directory, 'outside', 'x.md'), 'ngoài');
  await symlink(join(directory, 'outside'), join(references, 'dir'));
  await assert.rejects(agents.readReference('sec', 'dir/x.md', cwd), /liên kết tượng trưng/);
  assert.deepEqual((await agents.references('sec', cwd)).files, ['ok.md']);

  await writeRepoAgent(cwd, 'linked', 'auto');
  await symlink(join(directory, 'outside'), join(repoRoot, 'agents', 'linked', 'references'));
  await assert.rejects(agents.references('linked', cwd), /liên kết tượng trưng/);
  await assert.rejects(agents.readReference('linked', 'x.md', cwd), /liên kết tượng trưng/);
});

test('agent references: files over 128 KiB are rejected', async (t) => {
  const { library: { agents }, cwd } = await fixture(t);
  await writeRepoAgent(cwd, 'big', 'auto');
  await writeReference(join(cwd, '.utracode'), 'big', 'small.md', 'x'.repeat(maxFileBytes));
  await writeReference(join(cwd, '.utracode'), 'big', 'large.md', 'x'.repeat(maxFileBytes + 1));
  assert.equal((await agents.readReference('big', 'small.md', cwd)).text.length, maxFileBytes);
  await assert.rejects(agents.readReference('big', 'large.md', cwd), /vượt giới hạn 128 KiB/);
});

test('provider settings: disabledProviders is stored on the host, validated and read back through the RPC', async (t) => {
  const { library, dataDir } = await fixture(t);
  assert.deepEqual(await library.settings.disabledProviders(), []);
  assert.deepEqual(await library.settings.saveDisabledProviders(['codex']), ['codex']);
  assert.equal(JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8')).disabledProviders[0], 'codex');
  // Một instance mới đọc lại từ tệp (cấu hình nằm trên host, không nằm trong bộ nhớ).
  assert.deepEqual(await createLibrary({ dataDir }).settings.disabledProviders(), ['codex']);
  // Không tắt được mọi provider, tên lạ hoặc lặp.
  await assert.rejects(library.settings.saveDisabledProviders(['codex', 'claude']), /ít nhất một provider/);
  await assert.rejects(library.settings.saveDisabledProviders(['gemini']));
  assert.deepEqual(await library.settings.saveDisabledProviders(['codex', 'codex']), ['codex']);
  assert.deepEqual(await library.settings.disabledProviders(), ['codex']);

  const handlers = new Map();
  registerLibraryRpc({ handle: (contract, handler) => void handlers.set(contract.name, { contract, handler }) }, library);
  const call = async (name, input) => {
    const { contract, handler } = handlers.get(name);
    return contract.output.parse(await handler(contract.input.parse(input), {}));
  };
  assert.deepEqual(await call('providers.get', {}), { disabledProviders: ['codex'] });
  assert.deepEqual(await call('providers.save', { disabledProviders: ['claude'] }), { disabledProviders: ['claude'] });
  assert.deepEqual(await call('providers.get', {}), { disabledProviders: ['claude'] });
  assert.throws(() => handlers.get('providers.save').contract.input.parse({ disabledProviders: ['codex', 'claude'] }));
  assert.deepEqual(await call('providers.save', { disabledProviders: [] }), { disabledProviders: [] });

  // Tệp hỏng hoặc không hợp lệ không khoá plugin: coi như không tắt gì.
  await writeFile(join(dataDir, 'settings.json'), '{"disabledProviders":["codex","claude"]}');
  assert.deepEqual(await library.settings.disabledProviders(), []);
  await writeFile(join(dataDir, 'settings.json'), 'not json');
  assert.deepEqual(await library.settings.disabledProviders(), []);
});
