import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSettings } from "./client/agents-settings";
import { WorkflowSettings } from "./client/workflows-settings";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addSettingsScreen({ id: "workflows", title: "Workflows", icon: "Workflow", Component: WorkflowSettings }),
    client.addSettingsScreen({ id: "agents", title: "Agents", icon: "Bot", Component: AgentSettings }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
