import type { PaseoApi } from "@getpaseo/client";
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { Settings } from "../library/settings.ts";
import { buildMemoryPrompt, memoryLoadFailure } from "./prompt.ts";
import { memoryDir, projectMemoryLocation, readMemorySnapshot, type MemoryLocation } from "./store.ts";
import { defineMemoryTools } from "./tools.ts";

// Label Paseo đặt cho agent do agent khác tạo.
const parentLabel = "paseo.parent-agent-id";
const projectFraming = {
  title: "Project memory",
  intro: "Project này có memory dùng chung cho mọi agent (Main, Worker, mọi provider). Bạn nhận phần ghi chú và header các topic bên dưới; thân topic đọc khi cần.",
};

export type Framing = { title: string; intro: string };
type Who = { metadata: Readonly<Record<string, unknown>>; parent: string | null | undefined };

// Mọi workspace của một project (kể cả worktree) dùng memory ở root checkout, để memory không tách theo nhánh.
// `framing` đổi tiêu đề/lời mở cho agent đặc biệt (Bot) và bỏ qua công tắc host: memory của Bot luôn bật.
export function createProjectMemory(deps: { settings: Pick<Settings, "projectMemoryEnabled">; framing?: (who: Who) => Framing | undefined }) {
  async function locate(workspaceId: string | null, who: Who, paseo: PaseoApi): Promise<MemoryLocation | null> {
    if (!workspaceId) return null;
    if (!deps.framing?.(who) && !await deps.settings.projectMemoryEnabled()) return null;
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    return workspace?.projectRootPath ? projectMemoryLocation(workspace.projectRootPath) : null;
  }

  const tools = defineMemoryTools((agent, paseo) => locate(agent.workspaceId, { metadata: agent.metadata, parent: agent.parentAgentId }, paseo));

  // Prompt và tool cho một lần mở phiên. Memory lỗi thành một dòng thông báo, không làm hỏng việc mở phiên.
  async function launch(request: Pick<PluginSessionOpenRequest, "workspaceId" | "metadata" | "labels" | "purpose" | "background">, paseo: PaseoApi): Promise<{ prompt: string; tools: AgentToolDefinition[] } | null> {
    if (request.purpose !== "interactive" || request.background) return null;
    const who = { metadata: request.metadata, parent: request.labels?.[parentLabel] };
    const { title, intro } = deps.framing?.(who) ?? projectFraming;
    let location: MemoryLocation | null;
    try {
      location = await locate(request.workspaceId, who, paseo);
    } catch (error) {
      console.error("[UtraCode] Không xác định được project memory.", error);
      return null;
    }
    if (!location) return null;
    const dir = memoryDir(location);
    try {
      return { prompt: buildMemoryPrompt({ title, intro, dir, snapshot: await readMemorySnapshot(location) }), tools };
    } catch (error) {
      return { prompt: memoryLoadFailure(title, dir, error), tools };
    }
  }

  return { launch, tools };
}

export type ProjectMemory = ReturnType<typeof createProjectMemory>;
