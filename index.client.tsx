import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSettings } from "./client/agents-settings";
import { AutoResumeSettings } from "./client/auto-resume-settings";
import { BotScreen, BotSidebarItem } from "./client/bot-screen";
import { MemorySettings } from "./client/memory-settings";
import { WorkflowSettings } from "./client/workflows-settings";
import { bundledCommands } from "./shared/commands.generated";
import { agentProvider, focusedAgentId, pickThinking, runSlashCommand } from "./shared/commands";
import { providerSettingsRpc } from "./shared/library";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addSettingsScreen({ id: "workflows", title: "Workflows", icon: "Workflow", Component: WorkflowSettings }),
    client.addSettingsScreen({ id: "agents", title: "Agents", icon: "Bot", Component: AgentSettings }),
    client.addSettingsScreen({ id: "memory", title: "Memory", icon: "Brain", Component: MemorySettings }),
    client.addSettingsScreen({ id: "auto-resume", title: "Tự chạy tiếp", icon: "TimerReset", Component: AutoResumeSettings }),
    // Bot: trợ lý cá nhân của host, mở từ dòng trên sidebar.
    client.addScreen({ id: "bot", title: "Bot", Component: BotScreen }),
    client.addSidebarHeaderItem({ id: "bot", title: "Bot", Component: BotSidebarItem }),
    // Mỗi lệnh đăng ký `workspace` cho mọi chat: Paseo chỉ ẩn lệnh `agent` trong draft, còn lệnh `workspace`
    // hiện ở cả draft lẫn chat có agent. Văn bản lệnh không tới agent; onSubmit tự gửi/tạo.
    // Lỗi thì reject và Paseo hiện toast.
    ...bundledCommands.map((command) =>
      client.addSlashCommand({
        name: command.name,
        description: command.description,
        argumentHint: command.argumentHint,
        context: "workspace",
        onSubmit: ({ paseo, rpc, workspace, workspaceLayout, args }) =>
          runSlashCommand(
            {
              focusedAgentId: () => focusedAgentId(workspaceLayout.get()),
              send: (agentId, prompt) => paseo.agents.ref(agentId).send(prompt),
              create: async ({ prompt, title }) => {
                const disabled = await rpc(providerSettingsRpc, {}).then((r) => r.disabledProviders, () => []);
                const provider = agentProvider(disabled);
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
            command,
            args,
          ).then(() => undefined),
      }),
    ),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
