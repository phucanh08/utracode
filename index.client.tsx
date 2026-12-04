import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSettings } from "./client/agents-settings";
import { WorkflowSettings } from "./client/workflows-settings";
import { docsAgentProvider, docsCommands, pickThinking, runDocsCommand, focusedAgentId } from "./shared/docs-commands";
import { providerSettingsRpc } from "./shared/library";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addSettingsScreen({ id: "workflows", title: "Workflows", icon: "Workflow", Component: WorkflowSettings }),
    client.addSettingsScreen({ id: "agents", title: "Agents", icon: "Bot", Component: AgentSettings }),
    // Một đăng ký `workspace` cho mọi chat: Paseo chỉ ẩn lệnh `agent` trong draft, còn lệnh `workspace`
    // hiện ở cả draft lẫn chat có agent. Văn bản lệnh không tới agent; onSubmit tự gửi/tạo.
    // Lỗi thì reject và Paseo hiện toast.
    ...docsCommands.map(({ name, mode, description, argumentHint }) =>
      client.addSlashCommand({
        name,
        description,
        argumentHint,
        context: "workspace",
        onSubmit: ({ paseo, rpc, workspace, workspaceLayout, args }) =>
          runDocsCommand(
            {
              focusedAgentId: () => focusedAgentId(workspaceLayout.get()),
              send: (agentId, prompt) => paseo.agents.ref(agentId).send(prompt),
              create: async ({ prompt, title }) => {
                const disabled = await rpc(providerSettingsRpc, {}).then((r) => r.disabledProviders, () => []);
                const provider = docsAgentProvider(disabled);
                const models = await paseo.providers.listModels(provider.split("/")[0]!).then((r) => r.models, () => undefined);
                const thinkingOptionId = pickThinking(models, provider.split("/").slice(1).join("/"));
                return paseo.workspaces.ref(workspace.id).agents.create({
                  config: { provider, ...(thinkingOptionId ? { thinkingOptionId } : {}) },
                  prompt,
                  title,
                });
              },
              // Paseo tự thêm tab cho agent mới; open chỉ để focus. Lỗi ở đây không làm hỏng việc đã tạo.
              open: (agentId) => {
                try {
                  workspaceLayout.open({ panelId: "paseo/agent", params: { agentId } });
                } catch {}
              },
            },
            mode,
            args,
          ).then(() => undefined),
      }),
    ),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
