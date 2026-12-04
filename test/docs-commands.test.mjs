import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildDocsPrompt, docsAgentProvider, docsAgentTitle, docsCommands, focusedAgentId, pickThinking, runDocsCommand,
} from '../shared/docs-commands.ts';

for (const mode of ['init', 'update']) {
  test(`buildDocsPrompt ${mode}: args rỗng dùng phạm vi mặc định`, () => {
    for (const args of ['', '   \n']) {
      const p = buildDocsPrompt(mode, args);
      assert.match(p, new RegExp(`/docs-${mode}`));
      assert.match(p, new RegExp(`mode \`${mode}\``));
      assert.match(p, /utracode:update-documentation/);
      assert.match(p, /không push/);
      assert.match(p, /Không ghi đè CLAUDE\.md/);
      assert.match(p, /Người dùng không nêu phạm vi/);
      assert.doesNotMatch(p, /nguyên văn/);
    }
    assert.match(buildDocsPrompt('init', ''), /toàn bộ repo/);
    assert.match(buildDocsPrompt('update', ''), /thay đổi gần đây so với nhánh đích/);
  });

  test(`buildDocsPrompt ${mode}: args được đưa nguyên văn vào phạm vi`, () => {
    const p = buildDocsPrompt(mode, '  chỉ docs/architecture.md  ');
    assert.match(p, /nguyên văn\): chỉ docs\/architecture\.md$/m);
    assert.doesNotMatch(p, /Người dùng không nêu phạm vi/);
  });
}

test('docsCommands: hai lệnh, tên duy nhất, ánh xạ đúng mode', () => {
  assert.deepEqual(
    docsCommands.map((c) => [c.name, c.mode]),
    [['docs-init', 'init'], ['docs-update', 'update']],
  );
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

for (const mode of ['init', 'update']) {
  test(`runDocsCommand ${mode}: chat có agent thì gửi cho agent đó, không tạo mới`, async () => {
    const d = deps('a1');
    assert.equal(await runDocsCommand(d, mode, 'x'), 'sent');
    assert.deepEqual(d.calls, [['send', 'a1', buildDocsPrompt(mode, 'x')]]);
  });

  test(`runDocsCommand ${mode}: chat mới (draft) thì tạo agent mới rồi mở tab, không gửi`, async () => {
    const d = deps(null);
    assert.equal(await runDocsCommand(d, mode, ''), 'created');
    assert.deepEqual(d.calls, [
      ['create', { prompt: buildDocsPrompt(mode, ''), title: docsAgentTitle[mode] }],
      ['open', 'new1'],
    ]);
  });
}

test('runDocsCommand: lỗi send/create được ném ra để Paseo hiện toast', async () => {
  const boom = new Error('boom');
  await assert.rejects(runDocsCommand({ ...deps('a1'), send: async () => { throw boom; } }, 'init', ''), boom);
  await assert.rejects(runDocsCommand({ ...deps(null), create: async () => { throw boom; } }, 'init', ''), boom);
});

test('docs titles và provider mặc định theo Main, tôn trọng provider bị tắt', () => {
  assert.deepEqual(docsAgentTitle, { init: 'Docs init', update: 'Docs update' });
  assert.equal(docsAgentProvider([]), 'claude/claude-opus-5-5');
  assert.equal(docsAgentProvider(['codex']), 'claude/claude-opus-5-5');
  assert.equal(docsAgentProvider(['claude']), 'codex/gpt-6.2-astra');
  assert.equal(docsAgentProvider(['claude', 'codex']), 'claude/claude-opus-5-5');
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
