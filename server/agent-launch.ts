export function agentLaunchConfig(profile: {
  provider: string;
  model: string;
  thinkingOptionId: string;
  modeId: string;
  options?: Record<string, unknown>;
  systemPrompt: string;
}) {
  const { provider, model, thinkingOptionId, modeId, options, systemPrompt } = profile;
  return { provider: `${provider}/${model}`, thinkingOptionId, modeId, options, systemPrompt };
}
