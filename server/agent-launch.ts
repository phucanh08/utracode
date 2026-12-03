import { roleOptions, withToolRestrictions } from "../shared/profiles.ts";

export function agentLaunchConfig(config: {
  provider: string;
  model: string;
  thinkingOptionId?: string;
  modeId: string;
  systemPrompt: string;
  id?: string;
  tools?: readonly string[];
  disallowedTools?: readonly string[];
}) {
  const { provider, model, thinkingOptionId, modeId, systemPrompt, id, tools, disallowedTools } = config;
  return {
    provider: `${provider}/${model}`,
    ...(thinkingOptionId === undefined ? {} : { thinkingOptionId }),
    modeId,
    options: roleOptions(provider, { tools, disallowedTools }),
    // Prompt ghép lúc launch: câu nhắc `tools` cho mọi provider, câu nhắc `disallowedTools` chỉ cho provider không chặn được.
    systemPrompt: withToolRestrictions(systemPrompt, { tools, disallowedTools, provider, agentId: id }),
  };
}
