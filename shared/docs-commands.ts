/** Prompt cho slash command tạo/cập nhật docs. Thuần, không import client/server. */

export type DocsMode = "init" | "update";

export const docsCommands = [
  {
    name: "docs-init",
    mode: "init",
    description: "Tạo docs cho repo (AGENTS.md + docs/ + docs/decisions) bằng workflow update-documentation",
    argumentHint: "[ghi chú]",
  },
  {
    name: "docs-update",
    mode: "update",
    description: "Cập nhật docs khớp với thay đổi gần đây bằng workflow update-documentation",
    argumentHint: "[phạm vi hoặc ghi chú]",
  },
] as const satisfies readonly { name: string; mode: DocsMode; description: string; argumentHint: string }[];

const defaultScope: Record<DocsMode, string> = {
  init: "toàn bộ repo",
  update: "khớp docs với các thay đổi gần đây so với nhánh đích (base của nhánh hiện tại)",
};

export function buildDocsPrompt(mode: DocsMode, args: string): string {
  const note = args.trim();
  const scope = note
    ? `Phạm vi/ghi chú từ người dùng (nguyên văn): ${note}`
    : `Người dùng không nêu phạm vi: mặc định ${defaultScope[mode]}.`;
  return [
    `Người dùng vừa gõ lệnh /docs-${mode}. Hãy tạo hoặc cập nhật tài liệu của repo hiện tại, mode \`${mode}\`.`,
    "",
    `- Giao một Worker chạy workflow \`utracode:update-documentation\` (dùng bản repo \`.utracode/workflows/update-documentation.md\` nếu có) với mode \`${mode}\`. Điều phối theo quy trình sẵn có: brief, review, báo cáo.`,
    `- ${scope}`,
    "- Theo quy ước docs sẵn có của repo; chưa có thì dựng AGENTS.md + docs/ + docs/decisions. Không ghi đè CLAUDE.md đã có.",
    "- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.",
    "- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng.",
  ].join("\n");
}
