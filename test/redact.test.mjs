import './isolate-home.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';
import { redactSecrets } from '../server/redact.ts';
import { formatForkContext, forkContextLimit, selectRecentLines } from '../server/fork-context.ts';

// Giá trị giả dựng ngay trong test, không phải secret thật.
const cases = [
  ['sk-', 'sk-proj-AbCdEf0123456789AbCdEf0123456789', 'api-key'],
  ['sk-ant', 'sk-ant-api03-AbCdEf0123456789_AbCdEf-0123456789', 'api-key'],
  ['ghp_', 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', 'github-token'],
  ['gho_', 'gho_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', 'github-token'],
  ['github_pat_', 'github_pat_' + '11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789', 'github-token'],
  ['AKIA', 'AKIAIOSFODNN7EXAMPLE', 'aws-key'],
  ['xoxb', 'xoxb-123456789012-abcdefghijklmnop', 'slack-token'],
  ['xoxp', 'xoxp-123456789012-abcdefghijklmnop', 'slack-token'],
  ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r', 'jwt'],
  ['bearer', 'Bearer abcDEF0123456789.tokenvalue-xyz', 'bearer'],
];

for (const [name, secret, type] of cases) {
  test(`redact: ${name}`, () => {
    const out = redactSecrets(`trước ${secret} sau`);
    assert.ok(!out.includes(secret.replace(/^Bearer /, '')), out);
    assert.ok(out.includes(`[REDACTED:${type}]`), out);
    assert.ok(out.startsWith('trước ') && out.endsWith(' sau'));
  });
}

test('redact: PEM private key block (nhiều dòng, và bị cắt dở)', () => {
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj';
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
  const out = redactSecrets(`khoá:\n${pem}\nxong`);
  assert.ok(!out.includes('MIIEvQ') && !out.includes('KcwggS'));
  assert.ok(out.includes('[REDACTED:private-key]') && out.endsWith('\nxong'));
  const rsa = redactSecrets(`-----BEGIN RSA PRIVATE KEY-----\n${body}`);
  assert.equal(rsa, '[REDACTED:private-key]');
});

test('redact: KEY=VALUE và "key": "value" theo tên khoá', () => {
  const values = ['hunter2hunter2', 'p@ss w0rd!', 'abc123'];
  const out = redactSecrets([
    `DB_PASSWORD=${values[0]}`,
    `{"api_key": "${values[1]}", "ok": 1}`,
    `export NPM_TOKEN='${values[2]}'`,
    `client_secret: ${values[0]}x`,
    `PRIVATE_KEY=zzzprivate999`,
  ].join('\n'));
  for (const v of [...values, 'zzzprivate999']) assert.ok(!out.includes(v), `${v} còn trong: ${out}`);
  assert.equal(out.match(/\[REDACTED:secret-field\]/g).length, 5);
  assert.ok(out.includes('DB_PASSWORD=') && out.includes('"api_key": ') && out.includes('"ok": 1'));
});

test('redact: text thường, SHA git, UUID, tên khoá vô hại không bị redact nhầm', () => {
  const plain = [
    'commit 01c2da7a1b2c3d4e5f60718293a4b5c6d7e8f901 sửa lỗi',
    'id 123e4567-e89b-12d3-a456-426614174000 và 0123456789abcdef0123456789abcdef',
    'max_tokens: 4096 và token count = 5, "tokens": 12',
    'Tôi dùng skeleton-key và task-1234567890123456 cho sk lẻ, Bearer ngắn',
    'password của người dùng nằm ở vault (không có giá trị)',
    'https://example.com/path?x=1#frag',
  ].join('\n');
  assert.equal(redactSecrets(plain), plain);
});

test('fork context: redact trước khi đưa vào context, trần 100 KiB và 8 KiB mỗi mục vẫn đúng', () => {
  const secret = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const text = formatForkContext([`[Agent] token ${secret} đây`, 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG']);
  assert.ok(!text.includes(secret) && !text.includes('wJalrXUtnFEMI'));
  assert.ok(text.includes('[REDACTED:github-token]') && text.includes('[REDACTED:secret-field]'));

  // Secret nằm sát ranh giới 8 KiB không được lọt ra dưới dạng mảnh bị cắt.
  const edge = 'x'.repeat(8 * 1024 - 20) + ' ' + secret;
  const [kept] = selectRecentLines([edge]).lines;
  assert.ok(!kept.includes('ghp_'), 'mảnh secret lọt qua ranh giới cắt');
  assert.ok(Buffer.byteLength(kept) <= 8 * 1024 + 8);

  const many = Array.from({ length: 400 }, (_, i) => `dòng ${i} ` + 'ế'.repeat(1000));
  assert.ok(Buffer.byteLength(formatForkContext(many)) <= forkContextLimit);
  const big = selectRecentLines(['y'.repeat(50000)]).lines[0];
  assert.ok(Buffer.byteLength(big) <= 8 * 1024 + 8);
});

test('redact: giá trị JSON có dấu nháy escape được che hết, không còn phần đuôi', () => {
  const out = redactSecrets('{"db_password": "abc\\"def-rest-of-secret", "x": 1}');
  assert.ok(!out.includes('rest-of-secret'), out);
  // Nháy đơn theo quy tắc shell (không có escape): giá trị 'q\'tail-secret' chỉ được che đến nháy đơn đầu tiên
  // sau nó, nên phần đuôi kiểu Python (tail-secret) CÓ THỂ LỘ. Đây là giới hạn đã chấp nhận, ghi ở docs/architecture.md (mục Fork).
  const single = redactSecrets("'api_key': 'q\\'tail-secret'");
  assert.ok(!single.includes("'q"), single);
  assert.ok(single.includes('[REDACTED:secret-field]'), single);
  assert.ok(single.includes('tail-secret'), 'giới hạn đã biết: phần đuôi sau \\\' trong nháy đơn có thể lộ: ' + single);
  assert.ok(out.includes('"x": 1'));
});

test('redact: thời gian tuyến tính trên chuỗi dài không có khoảng trắng', () => {
  for (const unit of ['a', 'a_', 'a-b.']) {
    const text = unit.repeat(Math.ceil(80_000 / unit.length));
    const started = performance.now();
    assert.equal(redactSecrets(text), text);
    assert.ok(performance.now() - started < 500, `chậm trên ${unit}`);
  }
  // Token thật ở cuối chuỗi dài vẫn bị che.
  assert.ok(redactSecrets('x'.repeat(50_000) + ' API_TOKEN=abcdef123').endsWith('API_TOKEN=[REDACTED:secret-field]'));
});

test('redact: chuỗi lặp từ khoá chạy tuyến tính, nháy shell kết thúc bằng gạch chéo, secret lồng trong giá trị khác', () => {
  for (const unit of ['TOKEN', 'SECRET_', 'password-']) {
    const text = unit.repeat(Math.ceil(80_000 / unit.length));
    const started = performance.now();
    redactSecrets(text);
    assert.ok(performance.now() - started < 500, `chậm trên ${unit}`);
  }
  const shell = redactSecrets("API_TOKEN='p@ss\\' # comment\nexport PASSWORD='hunter2\\'");
  assert.ok(!shell.includes('p@ss') && !shell.includes('hunter2'), shell);
  assert.ok(shell.includes('# comment'));
  const nested = redactSecrets('{"cmd": "export PASSWORD=hunter2 && run", "ok": true}');
  assert.ok(!nested.includes('hunter2'), nested);
  assert.ok(nested.includes('"ok": true'));
});

test('redact: hai phép gán nháy đơn shell cùng dòng đều được che', () => {
  const out = redactSecrets("export A_TOKEN='abc\\' B_PASSWORD='hunter2value'");
  assert.ok(!out.includes('hunter2value') && !out.includes('abc'), out);
});
