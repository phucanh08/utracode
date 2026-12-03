import './isolate-home.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';
import { agentLaunchConfig } from '../server/agent-launch.ts';
import { parseAgentFile, serializeAgentFile } from '../server/library/agent-file.ts';
import { claudeBuiltInTools, roleOptions, withToolRestrictions } from '../shared/profiles.ts';

const source = (extra = '') =>
  `---\nname: auditor\ndescription: Kiểm tra.\n${extra}mode: auto\n---\n\n# Auditor\n\nĐọc code.\n`;
const base = { model: 'm', modeId: 'auto', systemPrompt: '# Auditor' };

test('tools is a real field: parsed, not baked into the prompt, round-trips through serialize', () => {
  const parsed = parseAgentFile('auditor', source('tools: [Read, Grep]\ndisallowedTools: [Bash]\n'));
  assert.deepEqual(parsed.tools, ['Read', 'Grep']);
  assert.deepEqual(parsed.disallowedTools, ['Bash']);
  assert.equal(parsed.systemPrompt, '# Auditor\n\nĐọc code.');
  assert.deepEqual(parseAgentFile('auditor', serializeAgentFile(parsed)), parsed);
  // Dạng chuỗi phân tách bằng dấu phẩy vẫn được nhận.
  assert.deepEqual(parseAgentFile('auditor', source('tools: Read, Grep\n')).tools, ['Read', 'Grep']);
});

test('missing or empty tools means every tool and keeps the previous behaviour', () => {
  for (const extra of ['', 'tools: []\n']) {
    const parsed = parseAgentFile('auditor', source(extra));
    assert.deepEqual(parsed.tools, []);
    assert.ok(!serializeAgentFile(parsed).includes('tools:\n') && !/^tools:/m.test(serializeAgentFile(parsed)));
  }
  const claude = agentLaunchConfig({ ...base, provider: 'claude', disallowedTools: ['Write'] });
  assert.deepEqual(claude.options, { disallowedTools: ['Write'] });
  assert.equal(claude.systemPrompt, '# Auditor');
  assert.equal(agentLaunchConfig({ ...base, provider: 'claude' }).options, undefined);
  assert.equal(agentLaunchConfig({ ...base, provider: 'codex', disallowedTools: ['Write'] }).systemPrompt,
    '# Auditor\n\nKhông dùng các công cụ tương đương với: Write.');
});

test('claude gets only disallowedTools = (built-in − tools) ∪ disallowedTools, MCP untouched', () => {
  const options = roleOptions('claude', { tools: ['Read', 'grep', 'mcp__paseo__create_worker'], disallowedTools: ['Read', 'Custom'] });
  assert.ok(!('tools' in options));
  assert.deepEqual(Object.keys(options), ['disallowedTools']);
  const expected = [...claudeBuiltInTools.filter((tool) => !['Read', 'Grep', 'ToolSearch'].includes(tool)), 'Read', 'Custom'];
  assert.deepEqual([...options.disallowedTools].sort(), [...new Set(expected)].sort());
  assert.ok(!options.disallowedTools.some((tool) => tool.startsWith('mcp__')));
  assert.ok(options.disallowedTools.includes('Bash') && options.disallowedTools.includes('Write'));
  assert.deepEqual(roleOptions('claude', { tools: ['Read'] }).disallowedTools.includes('Read'), false);
});

test('ToolSearch is never blocked by the allowlist subtraction (MCP tools load through it), other built-ins still are', () => {
  for (const tools of [['Read'], ['Read', 'Grep', 'Glob', 'Write'], ['mcp__paseo__create_worker']]) {
    const { disallowedTools } = roleOptions('claude', { tools });
    assert.ok(!disallowedTools.some((tool) => tool.toLowerCase() === 'toolsearch'));
    assert.ok(disallowedTools.includes('Skill') && disallowedTools.includes('Bash') === !tools.includes('Bash'));
  }
  // Chỉ khi người dùng tự cấm tường minh thì ToolSearch mới bị chặn.
  const explicit = roleOptions('claude', { tools: ['Read'], disallowedTools: ['ToolSearch'] });
  assert.ok(explicit.disallowedTools.includes('ToolSearch'));
  assert.ok(!('tools' in explicit));
});

test('codex gets only the prompt reminder, composed at launch', () => {
  const config = agentLaunchConfig({ ...base, provider: 'codex', tools: ['Read', 'Grep'], disallowedTools: ['Write'] });
  assert.equal(config.options, undefined);
  assert.equal(config.systemPrompt,
    '# Auditor\n\n## Giới hạn công cụ\n\n- Khi thao tác với kho mã, chỉ dùng công cụ tương ứng với: Read, Grep.' +
    '\n\nKhông dùng các công cụ tương đương với: Write.');
  const claude = agentLaunchConfig({ ...base, provider: 'claude', tools: ['Read'] });
  assert.ok(claude.systemPrompt.includes('chỉ dùng công cụ tương ứng với: Read.'));
  assert.ok(!('tools' in claude.options));
  assert.ok(claude.options.disallowedTools.includes('Bash') && !claude.options.disallowedTools.includes('Read'));
  assert.ok(withToolRestrictions('x', { tools: ['Read'], agentId: 'workflow-maker' }).includes('- Chỉ dùng công cụ'));
});

test('guard: provider options for claude only contain keys Paseo accepts ({disallowedTools})', () => {
  const allowedKeys = new Set(['disallowedTools']);
  const scopes = [{}, { disallowedTools: ['Write'] }, { tools: ['Read'] }, { tools: ['Read', 'ToolSearch'], disallowedTools: ['ToolSearch'] }, { tools: ['mcp__paseo__create_worker'] }];
  for (const scope of scopes) {
    for (const options of [roleOptions('claude', scope), agentLaunchConfig({ ...base, provider: 'claude', ...scope }).options]) {
      for (const key of Object.keys(options ?? {})) assert.ok(allowedKeys.has(key), `khoá lạ ${key}`);
    }
  }
});
