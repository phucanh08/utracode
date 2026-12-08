import type { PaseoApi } from "@getpaseo/client";
import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { Settings } from "../library/settings.ts";
import { buildMemoryPrompt, memoryLoadFailure } from "./prompt.ts";
import { memoryDir, projectMemoryLocation, readMemorySnapshot, type MemoryLocation } from "./store.ts";
import { defineMemoryTools } from "./tools.ts";

const title = "Project memory";
const intro = "Project này có memory dùng chung cho mọi agent (Main, Worker, mọi provider). Bạn nhận phần ghi chú và header các topic bên dưới; thân topic đọc khi cần.";

// Mọi workspace của một project (kể cả worktree) dùng memory ở root checkout, để memory không tách theo nhánh.
export function createProjectMemory(deps: { settings: Pick<Settings, "projectMemoryEnabled">; skip?: (metadata: Readonly<Record<string, unknown>>) => boolean }) {
  async function locate(workspaceId: string | null, metadata: Readonly<Record<string, unknown>>, paseo: PaseoApi): Promise<MemoryLocation | null> {
    if (!workspaceId || deps.skip?.(metadata)) return null;
    if (!await deps.settings.projectMemoryEnabled()) return null;
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    return workspace?.projectRootPath ? projectMemoryLocation(workspace.projectRootPath) : null;
  }

  const tools = defineMemoryTools((agent, paseo) => locate(agent.workspaceId, agent.metadata, paseo));

  // Prompt và tool cho một lần mở phiên. Memory lỗi thành một dòng thông báo, không làm hỏng việc mở phiên.
  async function launch(request: Pick<PluginSessionOpenRequest, "workspaceId" | "metadata" | "purpose" | "background">, paseo: PaseoApi): Promise<{ prompt: string; tools: AgentToolDefinition[] } | null> {
    if (request.purpose !== "interactive" || request.background) return null;
    let location: MemoryLocation | null;
    try {
      location = await locate(request.workspaceId, request.metadata, paseo);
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
