import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { agentProfiles, worker, workerSystemPrompt, workflowMaker } from "../shared/profiles";

type HostConfig = Awaited<ReturnType<PluginPaseoApi["config"]["get"]>>["config"];
type AgentProfile = NonNullable<HostConfig["agentProfiles"]>[number];

function hostProfile(definition: AgentProfile, saved?: AgentProfile): AgentProfile {
  const provider = saved?.provider ?? definition.provider;
  const options = provider === definition.provider && definition.options
    ? { ...saved?.options, ...definition.options }
    : saved?.options;
  return {
    id: definition.id,
    name: definition.name,
    icon: saved?.icon,
    color: saved?.color,
    provider,
    model: saved?.model ?? definition.model,
    modeId: saved?.modeId ?? definition.modeId,
    thinkingOptionId: saved?.thinkingOptionId ?? definition.thinkingOptionId,
    featureValues: saved?.featureValues,
    options,
    notes: definition.notes,
    systemPrompt: definition.systemPrompt,
  };
}

export async function installProfiles(config: PluginPaseoApi["config"]) {
  const { config: current } = await config.get();
  const existing = current.agentProfiles ?? [];
  const savedProfiles = new Map(existing.map((profile) => [profile.id, profile]));
  const managedProfiles = new Map<string, AgentProfile>();
  for (const definition of Object.values(agentProfiles)) {
    const saved = savedProfiles.get(definition.id);
    const profile = hostProfile(definition, saved);
    if (definition.id !== workflowMaker.id) {
      profile.systemPrompt = workerSystemPrompt(definition);
    }
    managedProfiles.set(profile.id, profile);
  }

  const removedProfiles = new Set([worker.id, "utracode-worker", "utracode-lead"]);
  const updated = existing
    .filter(({ id }) => !removedProfiles.has(id))
    .map((profile) => managedProfiles.get(profile.id) ?? profile);

  for (const profile of managedProfiles.values()) {
    if (!savedProfiles.has(profile.id)) updated.push(profile);
  }

  if (
    existing.length !== updated.length ||
    existing.some(({ id }) => removedProfiles.has(id)) ||
    [...managedProfiles.values()].some((profile) => {
      const saved = savedProfiles.get(profile.id);
      return saved?.name !== profile.name ||
        saved?.notes !== profile.notes ||
        saved?.systemPrompt !== profile.systemPrompt ||
        JSON.stringify(saved?.options) !== JSON.stringify(profile.options);
    })
  ) {
    await config.patch({ agentProfiles: updated });
  }
}
