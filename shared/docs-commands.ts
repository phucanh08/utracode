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

// --- Chọn nhánh: chat có agent thì gửi, chat mới (draft) thì tạo agent mới. ---

export const docsAgentTitle: Record<DocsMode, string> = { init: "Docs init", update: "Docs update" };

const mainProvider = "claude/claude-opus-5-5";
const fallbackProvider = "codex/gpt-6.2-astra";
const preferredThinking = "high";

/** Provider/model cho agent mới (giống Main). Claude bị tắt trong Settings thì dùng codex. */
export function docsAgentProvider(disabledProviders: readonly string[]): string {
  return disabledProviders.includes("claude") && !disabledProviders.includes("codex") ? fallbackProvider : mainProvider;
}

/** `high` nếu model có mức đó; không thì để provider dùng mặc định (undefined). */
export function pickThinking(
  models: readonly { id: string; thinkingOptions?: readonly { id: string }[] | null }[] | undefined,
  modelId: string,
): string | undefined {
  const options = models?.find((model) => model.id === modelId)?.thinkingOptions;
  return options?.some((option) => option.id === preferredThinking) ? preferredThinking : undefined;
}

/** Agent đang focus trong layout workspace, hoặc null (draft, terminal, file…). */
export function focusedAgentId(layout: {
  focusedTabId: string | null;
  tabs: readonly { id: string; panelId: string; params: Readonly<Record<string, unknown>> }[];
}): string | null {
  const tab = layout.tabs.find((candidate) => candidate.id === layout.focusedTabId);
  const agentId = tab?.panelId === "paseo/agent" ? tab.params.agentId : undefined;
  return typeof agentId === "string" && agentId ? agentId : null;
}

export interface DocsCommandDeps {
  focusedAgentId(): string | null;
  send(agentId: string, prompt: string): Promise<void>;
  create(input: { prompt: string; title: string }): Promise<{ id: string }>;
  open(agentId: string): void;
}

export async function runDocsCommand(deps: DocsCommandDeps, mode: DocsMode, args: string): Promise<"sent" | "created"> {
  const prompt = buildDocsPrompt(mode, args);
  const agentId = deps.focusedAgentId();
  if (agentId) {
    await deps.send(agentId, prompt);
    return "sent";
  }
  const created = await deps.create({ prompt, title: docsAgentTitle[mode] });
  deps.open(created.id);
  return "created";
}
