import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  agentDefinitionsRpc, deleteAgentRpc, deleteWorkflowRpc, getAgentRpc, getWorkflowRpc,
  listAgentsRpc, listWorkflowsRpc, providerSettingsRpc, saveAgentRpc, saveProviderSettingsRpc, saveWorkflowRpc,
} from "../../shared/library.ts";
import { worker } from "../../shared/agent-profiles.generated.ts";
import { createAgentLibrary } from "./agents.ts";
import { defaultDataDir } from "./files.ts";
import { createSettings } from "./settings.ts";
import { createWorkflowLibrary } from "./workflows.ts";

export function createLibrary({ dataDir = defaultDataDir() }: { dataDir?: string } = {}) {
  const agents = createAgentLibrary(dataDir);
  return { dataDir, agents, workflows: createWorkflowLibrary(dataDir, agents), settings: createSettings(dataDir) };
}

export type Library = ReturnType<typeof createLibrary>;

type HandlerContext = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1];

// Màn settings không gắn với workspace. Lớp repo chỉ được đọc khi client chọn workspace.
async function workspaceDirectory({ paseo }: HandlerContext, workspaceId?: string) {
  if (!workspaceId) return;
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace?.workspaceDirectory) throw new Error("Không tìm thấy workspace đã chọn.");
  return workspace.workspaceDirectory;
}

export function registerLibraryRpc(server: Pick<PluginServerContext, "handle">, { agents, workflows, settings }: Library) {
  server.handle(listAgentsRpc, async ({ workspaceId }, context) => ({
    agents: await agents.list(await workspaceDirectory(context, workspaceId)),
  }));
  server.handle(getAgentRpc, async ({ id, workspaceId }, context) =>
    agents.get(id, await workspaceDirectory(context, workspaceId)));
  server.handle(saveAgentRpc, ({ agent, overwrite }) => agents.save(agent, overwrite));
  server.handle(deleteAgentRpc, async ({ id }) => ({ deleted: await agents.remove(id) }));
  server.handle(agentDefinitionsRpc, async () => ({
    // Gồm worker vì plugin từng cài profile này.
    definitions: [...await agents.hostDefinitions(), { ...worker, mode: "auto" as const, tools: [], disallowedTools: [] }],
  }));
  server.handle(providerSettingsRpc, async () => ({ disabledProviders: await settings.disabledProviders() }));
  server.handle(saveProviderSettingsRpc, async ({ disabledProviders }) => ({
    disabledProviders: await settings.saveDisabledProviders(disabledProviders),
  }));
  server.handle(listWorkflowsRpc, async ({ workspaceId }, context) => ({
    workflows: await workflows.list(await workspaceDirectory(context, workspaceId)),
  }));
  server.handle(getWorkflowRpc, async ({ kind, id, workspaceId }, context) =>
    workflows.get(kind, id, await workspaceDirectory(context, workspaceId)));
  server.handle(saveWorkflowRpc, ({ workflow, overwrite }) => workflows.save(workflow, overwrite));
  server.handle(deleteWorkflowRpc, async ({ kind, id }) => ({ deleted: await workflows.remove(kind, id) }));
}
