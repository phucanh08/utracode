/** Slash command đi kèm (`.utracode/commands/*.md`): render prompt và chọn gửi/tạo. Thuần, không import client/server. */

export interface SlashCommandDefinition {
  name: string;
  description: string;
  argumentHint: string;
  argumentDefault?: string;
  title?: string;
  template: string;
}

/** Thay `$ARGUMENTS` bằng args đã trim, hoặc `argumentDefault` (rỗng nếu không có) khi args rỗng. */
export function renderCommandPrompt(command: SlashCommandDefinition, args: string): string {
  const value = args.trim() || command.argumentDefault || "";
  return command.template.replaceAll("$ARGUMENTS", () => value);
}

// --- Chọn nhánh (chung cho mọi lệnh): chat có agent thì gửi, chat mới (draft) thì tạo agent mới. ---

const mainProvider = "claude/claude-opus-5-5";
const fallbackProvider = "codex/gpt-6.2-astra";
const preferredThinking = "high";

/** Provider/model cho agent mới (giống Main). Claude bị tắt trong Settings thì dùng codex. */
export function agentProvider(disabledProviders: readonly string[]): string {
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

export interface SlashCommandDeps {
  focusedAgentId(): string | null;
  send(agentId: string, prompt: string): Promise<void>;
  create(input: { prompt: string; title: string }): Promise<{ id: string }>;
  open(agentId: string): void;
}

export async function runSlashCommand(
  deps: SlashCommandDeps, command: SlashCommandDefinition, args: string,
): Promise<"sent" | "created"> {
  const prompt = renderCommandPrompt(command, args);
  const agentId = deps.focusedAgentId();
  if (agentId) {
    await deps.send(agentId, prompt);
    return "sent";
  }
  const created = await deps.create({ prompt, title: command.title ?? `/${command.name}` });
  deps.open(created.id);
  return "created";
}
