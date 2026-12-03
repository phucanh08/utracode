import type { PaseoApi, PaseoProviderModelsResult } from "@getpaseo/client";
import { modelProviderConflict, modelSelection, type AgentModelDefaults } from "../shared/library.ts";
import { modeIds, workerSelection } from "../shared/profiles.ts";

type Provider = keyof typeof modeIds;
type Mode = keyof typeof modeIds.codex;
type ListedModel = NonNullable<PaseoProviderModelsResult["models"]>[number] & { thinkingOptionIds?: string[] };
type Selection = { provider: Provider; model: string; thinkingOptionId?: string };
const cacheMs = 5 * 60_000;

function effortsFor(model: ListedModel) {
  return model.thinkingOptionIds ?? model.thinkingOptions?.map(({ id }) => id) ?? [];
}

export function isModelLimitError(error?: string | null) {
  return /(?<![a-z0-9])(?:429|rate[\s_-]*limit(?:ed|s)?|quota|usage[\s_-]*limit|overloaded|too many requests|resource[\s_-]+exhausted)(?![a-z0-9])/i.test(error ?? "");
}

function displayModel({ provider, model }: Pick<Selection, "provider" | "model">) {
  return `${provider}/${model}`;
}

async function providerProblems(paseo: PaseoApi) {
  // Thiếu dữ liệu từ host không phải là bằng chứng provider không dùng được.
  const [availability, usage] = await Promise.allSettled([
    paseo.providers.listAvailable(),
    paseo.providers.listUsage(),
  ]);
  const problems = new Map<string, string>();
  if (availability.status === "fulfilled" && !availability.value.error) {
    for (const entry of availability.value.providers) {
      if (!entry.available) problems.set(entry.provider, `provider ${entry.provider} không khả dụng`);
    }
    for (const provider of Object.keys(modeIds)) {
      if (!availability.value.providers.some((entry) => entry.provider === provider)) {
        problems.set(provider, `provider ${provider} không khả dụng`);
      }
    }
  }
  if (usage.status === "fulfilled") {
    for (const entry of usage.value.providers) {
      if (entry.status !== "available" || problems.has(entry.providerId)) continue;
      const active = (resetsAt?: string | null) => !resetsAt || !(Date.parse(resetsAt) <= Date.now());
      const exhausted = entry.windows.some(({ usedPct, remainingPct, resetsAt }) =>
        active(resetsAt) && ((usedPct ?? 0) >= 100 || (remainingPct ?? 100) <= 0),
      ) || entry.balances?.some(({ used, remaining, limit, resetsAt }) =>
        active(resetsAt) && ((remaining != null && remaining <= 0) || (limit != null && used != null && used >= limit)),
      );
      if (exhausted) problems.set(entry.providerId, `provider ${entry.providerId} đã hết quota`);
    }
  }
  return problems;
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

  async function chooseAlternative(
    paseo: PaseoApi, current: Selection, mode: Mode, excludedProvider: string | undefined,
    problems: Map<string, string>,
  ) {
    const other = current.provider === "codex" ? "claude" : "codex";
    for (const provider of [current.provider, other] as const) {
      if (provider === excludedProvider || problems.has(provider)) continue;
      const models = await listModels(paseo, provider).catch(() => []);
      const choices = models.filter((entry) =>
        entry.isSelectable !== false && (provider !== current.provider || entry.id !== current.model),
      );
      const model = choices.find((entry) => entry.isDefault) ?? choices[0];
      if (!model) continue;
      const efforts = effortsFor(model);
      const thinkingOptionId = [
        current.thinkingOptionId,
        model.thinkingOptions?.find((option) => option.isDefault)?.id,
        model.defaultThinkingOptionId,
        "medium",
      ].find((id) => id && efforts.includes(id)) ?? efforts[0];
      return { provider, model: model.id, thinkingOptionId, modeId: modeIds[provider][mode] };
    }
  }

  async function suggestAlternative(
    paseo: PaseoApi, current: Selection, mode: Mode, excludedProvider?: string,
  ) {
    return chooseAlternative(paseo, current, mode, excludedProvider, await providerProblems(paseo));
  }

  type ResolveOptions = {
    mode?: Mode;
    requireEffort?: boolean;
    defaults?: AgentModelDefaults;
    // Provider không được dùng. Bên gọi chọn rõ provider/model trùng provider này thì báo lỗi;
    // nếu không chọn rõ (dùng mặc định) thì tự chuyển sang provider còn lại, và chạy cùng provider
    // với `sameProvider: true` khi provider còn lại không khả dụng.
    excludedProvider?: string;
  };

  async function resolveWorkerModel(
    paseo: PaseoApi, provider?: string, model?: string, effort?: string, options: ResolveOptions = {},
  ) {
    const first = await resolveExcluding(paseo, provider, model, effort, options);
    const { excludedProvider } = options;
    if (!first.error || !excludedProvider || provider !== undefined || model !== undefined) return first;
    // Không có lựa chọn rõ ràng và provider khác không dùng được: chạy cùng provider thay vì báo lỗi.
    const second = await resolveExcluding(paseo, provider, model, effort, { ...options, excludedProvider: undefined });
    if (!second.config) return first;
    if (second.config.provider !== excludedProvider) return second;
    const notice = `Kiểm chứng cùng provider (${excludedProvider}) vì provider còn lại không khả dụng. ${first.error}`;
    return { ...second, sameProvider: true, notice: [second.notice, notice].filter(Boolean).join(" ") };
  }

  async function resolveExcluding(
    paseo: PaseoApi, provider?: string, model?: string, effort?: string,
    { mode = "auto", requireEffort = false, defaults, excludedProvider }: ResolveOptions = {},
  ) {
    const conflict = modelProviderConflict({ provider, model });
    if (conflict) return { error: conflict };
    const requestedModel = modelSelection(model);
    const defaultModel = modelSelection(defaults?.model);
    const defaultProvider = defaults?.provider ?? defaultModel.provider;
    const explicitSelection = provider !== undefined || model !== undefined;
    provider ??= requestedModel.provider ?? defaultProvider;
    const useDefaults = provider === defaultProvider;
    const usesDefaultModel = !explicitSelection && !!defaultModel.model;
    model = requestedModel.model ?? (useDefaults ? defaultModel.model : undefined);
    effort ??= useDefaults ? defaults?.effort : undefined;
    if (!provider) {
      return { error: `Cần truyền provider và model. Chọn codex hoặc claude và dùng list_models để xem model và effort hợp lệ.\n\n${workerSelection}` };
    }
    if (provider !== "codex" && provider !== "claude") {
      return { error: `Provider "${provider}" chưa được hỗ trợ. Provider hợp lệ gồm codex và claude. Dùng list_models để xem model và effort.` };
    }
    if (!model) return { error: `Cần truyền model cho provider ${provider}. Dùng list_models để xem model và effort.\n\n${workerSelection}` };
    if (provider === excludedProvider && !explicitSelection) {
      // Mặc định trùng provider bị loại: dùng model mặc định của provider còn lại (cùng cơ chế dự phòng của model mặc định).
      const problems = await providerProblems(paseo);
      const current: Selection = { provider, model, thinkingOptionId: effort ?? (requireEffort ? undefined : "medium") };
      const config = await chooseAlternative(paseo, current, mode, excludedProvider, problems);
      if (config) {
        const reason = `verifier cần provider khác reviewer (${excludedProvider})`;
        return { config, usesDefaultModel, notice: modelSwitchNotice(current, config, reason) };
      }
      return { error: `Không có provider khác reviewer (${excludedProvider}) khả dụng cho verifier.` };
    }
    if (provider === excludedProvider) {
      return { error: `Chọn provider khác reviewer cho verifier. Provider hiệu lực của cả hai là ${provider}.` };
    }

    const current: Selection = { provider, model, thinkingOptionId: effort ?? (requireEffort ? undefined : "medium") };
    const problems = usesDefaultModel ? await providerProblems(paseo) : new Map<string, string>();
    const providerProblem = problems.get(provider);
    let models: ListedModel[] = [];
    if (!providerProblem) {
      try {
        models = await listModels(paseo, provider);
      } catch (error) {
        return { error: `Không lấy được danh sách model của ${provider}. ${String(error)}` };
      }
    }
    const selected = models.find(({ id }) => id === model);
    const reason = providerProblem ?? (!selected ? `Model "${model}" không hợp lệ.` : undefined);
    if (usesDefaultModel && reason) {
      const config = await chooseAlternative(paseo, current, mode, excludedProvider, problems);
      if (config) return { config, usesDefaultModel, notice: modelSwitchNotice(current, config, reason) };
      const constraint = excludedProvider ? ` Verifier cần provider khác reviewer (${excludedProvider}).` : "";
      return { error: `${reason} Không tìm được model dự phòng.${constraint}` };
    }

    const { thinkingOptionId } = current;
    if (!selected || !thinkingOptionId || !effortsFor(selected).includes(thinkingOptionId)) {
      const error = reason ?? (!thinkingOptionId ? `Cần truyền effort cho model "${model}".` :
        `Effort "${thinkingOptionId}" không hợp lệ cho model "${model}".`);
      const choices = models.map((entry) => `- ${entry.id}: ${effortsFor(entry).join(", ") || "(không có effort)"}`);
      return { error: [
        error,
        `Dùng list_models với provider "${provider}" để xem đầy đủ model và effort hợp lệ.`,
        ...(choices.length ? choices : ["(Không có model.)"]),
      ].join("\n") };
    }
    return { config: { ...current, model: selected.id, thinkingOptionId, modeId: modeIds[provider][mode] }, usesDefaultModel };
  }

  return Object.assign(resolveWorkerModel, { suggestAlternative });
}

export function modelSwitchNotice(previous: Selection, next: Selection, reason: string) {
  return `Đã dùng ${displayModel(next)} thay cho ${displayModel(previous)} vì ${reason}`;
}
