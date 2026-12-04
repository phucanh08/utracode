// Redact các mẫu giống secret trước khi context rời khỏi agent gọi (fork).
// Chạy tất định trong harness, luôn bật kể cả khi cùng provider.

const rules: Array<[type: string, pattern: RegExp]> = [
  // Khối PEM; nếu bị cắt dở (không có END) thì xoá tới hết chuỗi.
  ["private-key", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g],
  ["github-token", /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/g],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["aws-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g],
  ["api-key", /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{15,}/g],
  ["bearer", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi],
];

// Tên khoá chứa SECRET/TOKEN/PASSWORD/API_KEY/PRIVATE_KEY (vd NPM_TOKEN, AWS_SECRET_ACCESS_KEY, "db_password").
// Không khớp số nhiều "max_tokens" hay "token count" (không có dấu = hoặc :).
// Bắt đầu ở đầu token (lookbehind) để quét tuyến tính, không quét lại hậu tố của chuỗi dài không có khoảng trắng.
// Giá trị trong nháy chấp nhận dấu nháy đã escape (\" hoặc \').
const keyValue = /(?<![\w.-])(["']?)([\w.-]*(?:SECRET|TOKEN|PASSWORD|API_?KEY|PRIVATE_?KEY)(?!S\b)[\w.-]*)\1(\s*[=:]\s*)("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s"',;}]+)/gi;

export function redactSecrets(text: string): string {
  let out = text;
  for (const [type, pattern] of rules) out = out.replace(pattern, `[REDACTED:${type}]`);
  return out.replace(keyValue, (_all, quote: string, key: string, sep: string) =>
    `${quote}${key}${quote}${sep}[REDACTED:secret-field]`);
}
