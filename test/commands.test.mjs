import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { parseCommandFile, parseCommandFiles } from '../scripts/command-file.mjs';
import { bundledCommands } from '../shared/commands.generated.ts';
import { agentProvider, agentSelection, focusedAgentId, pickThinking, renderCommandPrompt, runSlashCommand } from '../shared/commands.ts';

const file = (fields = '', body = 'Prompt $ARGUMENTS') =>
  `---\ndescription: Mô tả\nargumentHint: "[x]"\n${fields}---\n${body}\n`;

test('parseCommandFile: đủ trường, tuỳ chọn và thân', () => {
  assert.deepEqual(parseCommandFile('my-cmd2.md', file('argumentDefault: mặc định\ntitle: Tiêu đề\n')), {
    name: 'my-cmd2', description: 'Mô tả', argumentHint: '[x]', argumentDefault: 'mặc định', title: 'Tiêu đề',
    template: 'Prompt $ARGUMENTS',
  });
  assert.equal(parseCommandFile('a.md', '---\ndescription: d\nargumentHint: ""\n---\nx').argumentHint, '');
});

test('parseCommandFile: lỗi rõ khi thiếu trường, tên sai, frontmatter hỏng', () => {
  assert.throws(() => parseCommandFile('a.md', '---\nargumentHint: ""\n---\nx'), /commands\/a\.md: .*description/s);
  assert.throws(() => parseCommandFile('a.md', '---\ndescription: d\n---\nx'), /argumentHint/);
  assert.throws(() => parseCommandFile('a.md', '---\ndescription: d\nargumentHint: ""\nlạ: 1\n---\nx'), /lạ/);
  for (const bad of ['Bad.md', 'a_b.md', '-a.md', 'a-.md', 'a b.md']) {
    assert.throws(() => parseCommandFile(bad, file()), /tên lệnh .* không hợp lệ/);
  }
  assert.throws(() => parseCommandFile('a.txt', file()), /đuôi \.md/);
  assert.throws(() => parseCommandFile('a.md', 'không frontmatter'), /thiếu frontmatter/);
  assert.throws(() => parseCommandFile('a.md', '---\n: [\n---\nx'), /YAML/);
  assert.throws(() => parseCommandFile('a.md', '---\ndescription: d\nargumentHint: ""\n---\n  \n'), /thân tệp/);
});

test('parseCommandFiles: trùng tên báo lỗi, kết quả sắp theo tên', () => {
  const out = parseCommandFiles([{ file: 'b.md', source: file() }, { file: 'a.md', source: file() }]);
  assert.deepEqual(out.map((c) => c.name), ['a', 'b']);
  assert.throws(
    () => parseCommandFiles([{ file: 'a.md', source: file() }, { file: 'a.md', source: file() }]),
    /trùng tên lệnh "a"/,
  );
});

test('renderCommandPrompt: $ARGUMENTS có args, không args, argumentDefault, ký tự $ trong args', () => {
  const c = { name: 'x', description: 'd', argumentHint: '', template: 'A $ARGUMENTS B $ARGUMENTS' };
  assert.equal(renderCommandPrompt(c, '  v  '), 'A v B v');
  assert.equal(renderCommandPrompt(c, ' \n'), 'A  B ');
  assert.equal(renderCommandPrompt({ ...c, argumentDefault: 'mặc định' }, ''), 'A mặc định B mặc định');
  assert.equal(renderCommandPrompt({ ...c, argumentDefault: 'mặc định' }, 'ok'), 'A ok B ok');
  assert.equal(renderCommandPrompt(c, "$& $1"), 'A $& $1 B $& $1');
});

const body = (mode, scope) => [
  `Người dùng vừa gõ lệnh /docs-${mode}. Hãy tạo hoặc cập nhật tài liệu của repo hiện tại, mode \`${mode}\`.`,
  '',
  `- Giao một Worker chạy workflow \`utracode:update-documentation\` (dùng bản repo \`.utracode/workflows/update-documentation.md\` nếu có) với mode \`${mode}\`. Điều phối theo quy trình sẵn có: brief, review, báo cáo.`,
  `- Phạm vi/ghi chú từ người dùng (nguyên văn): ${scope}`,
  '- Theo quy ước docs sẵn có của repo; chưa có thì dựng AGENTS.md + docs/ + docs/decisions. Không ghi đè CLAUDE.md đã có.',
  '- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.',
  '- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng.',
].join('\n');

test('lệnh đi kèm: generated khớp tệp nguồn, đúng ba lệnh docs với prompt mong đợi', async () => {
  assert.deepEqual(bundledCommands.map((c) => c.name), ['docs-init', 'docs-migrate', 'docs-update']);
  for (const command of bundledCommands) {
    const source = await readFile(new URL(`../.utracode/commands/${command.name}.md`, import.meta.url), 'utf8');
    assert.deepEqual(parseCommandFile(`${command.name}.md`, source), command, `${command.name}.md lệch bản generated, chạy npm run sync:agents`);
  }
  const [init, migrate, update] = bundledCommands;
  assert.equal(init.title, 'Docs init');
  assert.equal(update.title, 'Docs update');
  assert.equal(migrate.title, 'Docs migrate');
  assert.match(migrate.description, /bộ khung AGENTS\.md/);
  assert.match(migrate.template, /mode `migrate`/);
  assert.match(migrate.template, /\[CẦN QUYẾT ĐỊNH\]/);
  assert.match(renderCommandPrompt(migrate, ''), /Phạm vi\/ghi chú từ người dùng \(nguyên văn\): không nêu; mặc định toàn bộ docs hiện có của repo\./);
  assert.match(renderCommandPrompt(migrate, 'docs/'), /nguyên văn\): docs\//);
  assert.equal(renderCommandPrompt(init, ''), body('init', 'không nêu; mặc định toàn bộ repo.'));
  assert.equal(renderCommandPrompt(init, '  chỉ docs/  '), body('init', 'chỉ docs/'));
  assert.equal(
    renderCommandPrompt(update, '\n'),
    body('update', 'không nêu; mặc định khớp docs với các thay đổi gần đây so với nhánh đích (base của nhánh hiện tại).'),
  );
  assert.equal(renderCommandPrompt(update, 'architecture.md'), body('update', 'architecture.md'));
});

const tab = (id, panelId, params = {}) => ({ id, panelId, params });

test('focusedAgentId: chỉ tab paseo/agent đang focus mới có agent', () => {
  const tabs = [tab('t1', 'paseo/agent', { agentId: 'a1' }), tab('t2', 'paseo/draft'), tab('t3', 'paseo/file', { path: 'x' })];
  assert.equal(focusedAgentId({ focusedTabId: 't1', tabs }), 'a1');
  assert.equal(focusedAgentId({ focusedTabId: 't2', tabs }), null);
  assert.equal(focusedAgentId({ focusedTabId: 't3', tabs }), null);
  assert.equal(focusedAgentId({ focusedTabId: null, tabs }), null);
  assert.equal(focusedAgentId({ focusedTabId: 'zz', tabs }), null);
  assert.equal(focusedAgentId({ focusedTabId: 't1', tabs: [tab('t1', 'paseo/agent', {})] }), null);
});

const deps = (focused) => {
  const calls = [];
  return {
    calls,
    focusedAgentId: () => focused,
    send: async (id, prompt) => void calls.push(['send', id, prompt]),
    create: async (input) => (calls.push(['create', input]), { id: 'new1' }),
    open: (id) => void calls.push(['open', id]),
  };
};
const sample = { name: 'demo', description: 'd', argumentHint: '', template: 'Làm: $ARGUMENTS' };

test('runSlashCommand: chat có agent thì gửi cho agent đó, không tạo mới', async () => {
  const d = deps('a1');
  assert.equal(await runSlashCommand(d, sample, ' x '), 'sent');
  assert.deepEqual(d.calls, [['send', 'a1', 'Làm: x']]);
});

test('runSlashCommand: chat mới (draft) thì tạo agent mới rồi mở tab; title mặc định /name hoặc title của lệnh', async () => {
  let d = deps(null);
  assert.equal(await runSlashCommand(d, sample, ''), 'created');
  assert.deepEqual(d.calls, [['create', { prompt: 'Làm: ', title: '/demo' }], ['open', 'new1']]);
  d = deps(null);
  await runSlashCommand(d, { ...sample, title: 'Demo' }, 'a');
  assert.deepEqual(d.calls[0], ['create', { prompt: 'Làm: a', title: 'Demo' }]);
});

test('runSlashCommand: lỗi send/create được ném ra để Paseo hiện toast', async () => {
  const boom = new Error('boom');
  await assert.rejects(runSlashCommand({ ...deps('a1'), send: async () => { throw boom; } }, sample, ''), boom);
  await assert.rejects(runSlashCommand({ ...deps(null), create: async () => { throw boom; } }, sample, ''), boom);
});

test('provider mặc định theo Main, tôn trọng provider bị tắt', () => {
  assert.equal(agentProvider([]), 'claude/opus');
  assert.equal(agentProvider(['codex']), 'claude/opus');
  assert.equal(agentProvider(['claude']), 'codex/astra');
  assert.equal(agentProvider(['claude', 'codex']), 'claude/opus');
});

test('pickThinking: high khi model có, ngược lại để mặc định', () => {
  const models = [
    { id: 'm1', thinkingOptions: [{ id: 'low' }, { id: 'high' }] },
    { id: 'm2', thinkingOptions: [{ id: 'low' }] },
    { id: 'm3' },
  ];
  assert.equal(pickThinking(models, 'm1'), 'high');
  assert.equal(pickThinking(models, 'm2'), undefined);
  assert.equal(pickThinking(models, 'm3'), undefined);
  assert.equal(pickThinking(models, 'nope'), undefined);
  assert.equal(pickThinking(undefined, 'm1'), undefined);
});

const hostModels = {
  claude: [{ id: 'claude-opus-5' }, { id: 'opus[1m]' }, { id: 'claude-opus-5-6', thinkingOptions: [{ id: 'high' }] }, { id: 'claude-opus-5-5' }],
  codex: [{ id: 'gpt-6-astra' }, { id: 'gpt-6.3-astra', thinkingOptions: [{ id: 'low' }] }, { id: 'gpt-6.2-astra' }],
};

test('agentSelection: tạo agent bằng ID mới nhất của dòng, không gửi tên dòng cho Paseo', async () => {
  const list = async (provider) => ({ models: hostModels[provider] });
  assert.deepEqual(await agentSelection([], list), { provider: 'claude/claude-opus-5-6', thinkingOptionId: 'high' });
  assert.deepEqual(await agentSelection(['claude'], list), { provider: 'codex/gpt-6.3-astra' });
});

test('agentSelection: listModels lỗi hoặc host thiếu dòng thì báo lỗi, không tạo bằng tên dòng', async () => {
  await assert.rejects(agentSelection([], async () => { throw new Error('mất kết nối'); }), /model của claude.*mất kết nối/s);
  await assert.rejects(agentSelection([], async () => ({ error: 'chưa đăng nhập', models: null })), /model của claude.*chưa đăng nhập/s);
  await assert.rejects(agentSelection(['claude'], async () => ({ models: [{ id: 'gpt-6.2-sol' }] })), /dòng "astra".*gpt-6\.2-sol/s);
});
