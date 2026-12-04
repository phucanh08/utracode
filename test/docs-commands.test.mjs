import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildDocsPrompt, docsCommands } from '../shared/docs-commands.ts';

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
