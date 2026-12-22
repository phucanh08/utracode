/** Slash command đi kèm (`.utracode/commands/*.md`): render prompt và chọn gửi/tạo. Thuần, không import client/server. */
import { latestModel } from "./models.ts";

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

// Tên dòng: agentSelection đổi sang ID mới nhất trước khi gọi API Paseo (API này không hiểu tên dòng).
const mainProvider = "claude/opus";
const fallbackProvider = "codex/astra";
const preferredThinking = "high";

/** Provider/tên dòng cho agent mới (giống Main). Claude bị tắt trong Settings thì dùng codex. */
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

type ListModels = (provider: string) => Promise<{
  models?: readonly { id: string; isSelectable?: boolean | null; thinkingOptions?: readonly { id: string }[] | null }[] | null;
  error?: string | null;
}>;

/** `config` để tạo agent mới: ID mới nhất của dòng trên host. Không lấy được thì báo lỗi, không tạo bằng tên dòng. */
export async function agentSelection(
  disabledProviders: readonly string[], listModels: ListModels,
): Promise<{ provider: string; thinkingOptionId?: string }> {
  const [providerId = "", family = ""] = agentProvider(disabledProviders).split("/");
  const failed = (reason: string) => new Error(`Không lấy được danh sách model của ${providerId} nên chưa tạo agent. ${reason}`);
  const result = await listModels(providerId).catch((error) => {
    throw failed(String(error));
  });
  if (result.error || !result.models) throw failed(result.error ?? "Host chưa trả danh sách model.");
  const model = latestModel(result.models, family);
  if (!model) {
    const ids = result.models.map(({ id }) => id).join(", ") || "(không có model)";
    throw new Error(`Host không có model dòng "${family}" của ${providerId} nên chưa tạo agent. Model hiện có: ${ids}.`);
  }
  const thinkingOptionId = pickThinking(result.models, model.id);
  return { provider: `${providerId}/${model.id}`, ...(thinkingOptionId ? { thinkingOptionId } : {}) };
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
