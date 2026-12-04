import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSettings } from "./client/agents-settings";
import { WorkflowSettings } from "./client/workflows-settings";
import { buildDocsPrompt, docsCommands } from "./shared/docs-commands";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addSettingsScreen({ id: "workflows", title: "Workflows", icon: "Workflow", Component: WorkflowSettings }),
    client.addSettingsScreen({ id: "agents", title: "Agents", icon: "Bot", Component: AgentSettings }),
    // Văn bản lệnh không tới agent; onSubmit gửi prompt dựng sẵn cho chính agent hiện tại.
    // send() reject thì Paseo hiện toast với thông điệp lỗi.
    ...docsCommands.map(({ name, mode, description, argumentHint }) =>
      client.addSlashCommand({
        name,
        description,
        argumentHint,
        context: "agent",
        onSubmit: async ({ paseo, agent, args }) => {
          await paseo.agents.ref(agent.ref).send(buildDocsPrompt(mode, args));
        },
      }),
    ),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
