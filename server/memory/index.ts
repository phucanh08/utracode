import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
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
type Who = { agentId: string; parent: string | null | undefined };

// Thư mục riêng (Bot) mà memory chỉ cấp cho agent `isOwner`: memory luôn bật, tiêu đề riêng; agent khác ở đó không có memory.
export interface PrivateMemory {
  root: string;
  framing: Framing;
  isOwner(agentId: string, parent: string | null | undefined): Promise<boolean>;
}

const canonical = (path: string) => realpath(path).catch(() => resolve(path));

// Mọi workspace của một project (kể cả worktree) dùng memory ở root checkout, để memory không tách theo nhánh.
export function createProjectMemory(deps: { settings: Pick<Settings, "projectMemoryEnabled">; private?: PrivateMemory }) {
  async function locate(workspaceId: string | null, who: Who, paseo: PaseoApi): Promise<{ location: MemoryLocation; framing: Framing } | null> {
    if (!workspaceId) return null;
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    const root = workspace?.projectRootPath;
    if (!root) return null;
    const own = deps.private;
    if (own && await canonical(root) === await canonical(own.root)) {
      return await own.isOwner(who.agentId, who.parent) ? { location: projectMemoryLocation(root), framing: own.framing } : null;
    }
    if (!await deps.settings.projectMemoryEnabled()) return null;
    return { location: projectMemoryLocation(root), framing: projectFraming };
  }

  const tools = defineMemoryTools(async (agent, paseo) =>
    (await locate(agent.workspaceId, { agentId: agent.id, parent: agent.parentAgentId }, paseo))?.location ?? null);

  // Prompt và tool cho một lần mở phiên. Memory lỗi thành một dòng thông báo, không làm hỏng việc mở phiên.
  async function launch(
    request: Pick<PluginSessionOpenRequest, "agentId" | "workspaceId" | "labels" | "purpose" | "background">,
    paseo: PaseoApi,
  ): Promise<{ prompt: string; tools: AgentToolDefinition[] } | null> {
    if (request.purpose !== "interactive" || request.background) return null;
    let found;
    try {
      found = await locate(request.workspaceId, { agentId: request.agentId, parent: request.labels?.[parentLabel] }, paseo);
    } catch (error) {
      console.error("[UtraCode] Không xác định được project memory.", error);
      return null;
    }
    if (!found) return null;
    const { location, framing: { title, intro } } = found;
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
