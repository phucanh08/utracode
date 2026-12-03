import type { PaseoApi, PaseoProviderModelsResult } from "@getpaseo/client";
import { modeIds, workerSelection } from "../shared/profiles.ts";

type Provider = keyof typeof modeIds;
type ListedModel = NonNullable<PaseoProviderModelsResult["models"]>[number] & { thinkingOptionIds?: string[] };
const cacheMs = 5 * 60_000;

function effortsFor(model: ListedModel) {
  return model.thinkingOptionIds ?? model.thinkingOptions?.map(({ id }) => id) ?? [];
}

export function createWorkerModelResolver() {
  const cache = new Map<Provider, { expiresAt: number; models: Promise<ListedModel[]> }>();

  function listModels(paseo: PaseoApi, provider: Provider) {
    const cached = cache.get(provider);
    if (cached && cached.expiresAt > Date.now()) return cached.models;
    const models = paseo.providers.listModels(provider).then((result) => {
      if (result.error || !result.models) throw new Error(result.error ?? "Host chưa trả danh sách model.");
      return result.models;
    }).catch((error) => {
      if (cache.get(provider)?.models === models) cache.delete(provider);
      throw error;
    });
    cache.set(provider, { expiresAt: Date.now() + cacheMs, models });
    return models;
  }

  return async function resolveWorkerModel(paseo: PaseoApi, provider?: string, model?: string, effort = "medium") {
    if (!provider || !model) return { error: `Worker động cần cả provider và model.\n\n${workerSelection}` };
    if (provider !== "codex" && provider !== "claude") {
      return { error: `Worker động chưa hỗ trợ provider "${provider}". Provider hợp lệ: codex, claude.` };
    }

    let models: ListedModel[];
    try {
      models = await listModels(paseo, provider);
    } catch (error) {
      return { error: `Không lấy được danh sách model của ${provider}. ${String(error)}` };
    }
    const selected = models.find(({ id }) => id === model);
    if (!selected || !effortsFor(selected).includes(effort)) {
      const reason = selected ? `Effort "${effort}" không hợp lệ cho model "${model}".` : `Model "${model}" không hợp lệ.`;
      const choices = models.map((entry) => `- ${entry.id}: ${effortsFor(entry).join(", ") || "(không có effort)"}`);
      return { error: [reason, `Model và effort hợp lệ của ${provider}:`, ...(choices.length ? choices : ["(Không có model.)"])].join("\n") };
    }
    return { config: { provider, model, thinkingOptionId: effort, modeId: modeIds[provider].auto } };
  };
}
