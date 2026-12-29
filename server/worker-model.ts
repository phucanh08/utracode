import type { PaseoApi, PaseoProviderModelsResult } from "@getpaseo/client";
import { modelProviderConflict, modelSelection, type AgentModelDefaults } from "../shared/library.ts";
import { findModel, latestModel, parseModelId, sameModel } from "../shared/models.ts";
import { modeIds, workerSelection } from "../shared/profiles.ts";
import { isLimitMessage } from "./auto-resume/classify.ts";

type Provider = keyof typeof modeIds;
type Mode = keyof typeof modeIds.codex;
type ListedModel = NonNullable<PaseoProviderModelsResult["models"]>[number] & { thinkingOptionIds?: string[] };
type Selection = { provider: Provider; model: string; thinkingOptionId?: string };
const cacheMs = 5 * 60_000;

function effortsFor(model: ListedModel) {
  return model.thinkingOptionIds ?? model.thinkingOptions?.map(({ id }) => id) ?? [];
}

// Effort dùng được của model: effort đang có, mặc định của model, medium, rồi mức đầu tiên. Model không có effort thì undefined.
function pickEffort(model: ListedModel, current?: string) {
  const efforts = effortsFor(model);
  return [
    current,
    model.thinkingOptions?.find((option) => option.isDefault)?.id,
    model.defaultThinkingOptionId,
    "medium",
  ].find((id) => id && efforts.includes(id)) ?? efforts[0];
}

// Model dự phòng: bản mới nhất cùng dòng với model mặc định của host (model đó có thể là bản cũ), rồi cùng dòng với
// model đang thay, rồi phiên bản cao nhất còn lại. Chỉ khi không ID nào có phiên bản mới giữ mặc định của host.
function fallbackModel(models: ListedModel[], choices: ListedModel[], currentId: string) {
  // Host không đánh dấu mặc định thì thứ tự host trả là thứ tự ưu tiên.
  const base = models.find((entry) => entry.isDefault) ?? choices[0];
  for (const id of [base?.id, currentId]) {
    if (!id) continue;
    // Alias như `opus[1m]` (từ settings của Claude) không có phiên bản: bỏ hậu tố để ra tên dòng.
    const model = latestModel(choices, parseModelId(id)?.family ?? id.replace(/\[[^\]]*\]$/, ""));
    if (model) return model;
  }
  return latestModel(choices) ?? choices.find((entry) => entry.isDefault) ?? choices[0];
}

// Model khác có thể chạy được: hết giới hạn của gói, hoặc giới hạn tốc độ và quá tải của model này.
export function isModelLimitError(error?: string | null) {
  return isLimitMessage(error) || /(?<![a-z0-9])(?:429|rate[\s_-]*limit(?:ed|s)?|quota|usage[\s_-]*limit|overloaded|too many requests|resource[\s_-]+exhausted)(?![a-z0-9])/i.test(error ?? "");
}

function displayModel({ provider, model }: Pick<Selection, "provider" | "model">) {
  return `${provider}/${model}`;
}

async function providerProblems(paseo: PaseoApi, disabled: ReadonlySet<string>) {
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
  // Người dùng tạm tắt provider (D9): coi như không dùng được, nên cơ chế model dự phòng tự bỏ qua.
  for (const provider of disabled) problems.set(provider, `provider ${provider} đang tạm tắt trong Settings`);
  return problems;
}

type ResolverConfig = {
  // Provider người dùng tạm tắt (D9). Đọc mỗi lần gọi để bật lại có hiệu lực ngay.
  disabledProviders?: () => Promise<readonly string[]> | readonly string[];
};

// Provider còn bật sau khi trừ danh sách tắt. Không bao giờ rỗng: tắt hết thì coi như không tắt gì.
export function enabledProviders(disabled: readonly string[] = []) {
  const all = Object.keys(modeIds);
  const enabled = all.filter((provider) => !disabled.includes(provider));
  return enabled.length ? enabled : all;
}

export function createWorkerModelResolver({ disabledProviders }: ResolverConfig = {}) {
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

  // Không bao giờ tắt hết: danh sách tắt phủ mọi provider bị bỏ qua để không khoá cả plugin.
  async function disabledSet() {
    let list: readonly string[] = [];
    try {
      list = (await disabledProviders?.()) ?? [];
    } catch {
      // Không đọc được cấu hình thì coi như không tắt gì.
    }
    const enabled = enabledProviders(list);
    return new Set(Object.keys(modeIds).filter((provider) => !enabled.includes(provider)));
  }

  async function chooseAlternative(
    paseo: PaseoApi, current: Selection, mode: Mode, excludedProvider: string | undefined,
    problems: Map<string, string>, sameProviderOnly = false,
  ) {
    const other = current.provider === "codex" ? "claude" : "codex";
    for (const provider of (sameProviderOnly ? [current.provider] : [current.provider, other]) as Provider[]) {
      if (provider === excludedProvider || problems.has(provider)) continue;
      const models = await listModels(paseo, provider).catch(() => []);
      const choices = models.filter((entry) =>
        entry.isSelectable !== false && (provider !== current.provider || !sameModel(entry.id, current.model)),
      );
      const model = fallbackModel(models, choices, current.model);
      if (!model) continue;
      return { provider, model: model.id, thinkingOptionId: pickEffort(model, current.thinkingOptionId), modeId: modeIds[provider][mode] };
    }
  }

  async function suggestAlternative(
    paseo: PaseoApi, current: Selection, mode: Mode, excludedProvider?: string,
  ) {
    return chooseAlternative(paseo, current, mode, excludedProvider, await providerProblems(paseo, await disabledSet()));
  }

  type ResolveOptions = {
    mode?: Mode;
    requireEffort?: boolean;
    defaults?: AgentModelDefaults;
    // Provider không được dùng. Bên gọi chọn rõ provider/model trùng provider này thì báo lỗi;
    // nếu không chọn rõ (dùng mặc định) thì tự chuyển sang provider còn lại, và chạy cùng provider
    // với `sameProvider: true` khi provider còn lại không khả dụng.
    excludedProvider?: string;
    // Model của bên tạo kết quả. Khi phải kiểm chứng cùng provider thì chọn model khác model này.
    excludedModel?: string;
  };
  type Internal = ResolveOptions & { disabled?: ReadonlySet<string> };

  async function resolveWorkerModel(
    paseo: PaseoApi, provider?: string, model?: string, effort?: string, options: ResolveOptions = {},
  ) {
    const disabled = await disabledSet();
    const internal = { ...options, disabled };
    const first = await resolveExcluding(paseo, provider, model, effort, internal);
    const { excludedProvider } = options;
    // Bên tạo kết quả có thể được ghi bằng tên dòng: so sánh và báo bằng ID thật trên provider của nó.
    let { excludedModel } = options;
    if (excludedModel && excludedProvider && (!first.config || first.config.provider === excludedProvider)) {
      const name = modelSelection(excludedModel).model!;
      const models = await listModels(paseo, excludedProvider as Provider).catch(() => []);
      excludedModel = findModel(models, name)?.id ?? name;
    }
    const explicit = provider !== undefined || model !== undefined;
    const why = disabled.size ? "provider còn lại đang tạm tắt hoặc không khả dụng" : "provider còn lại không khả dụng";
    if (first.config && excludedProvider && first.config.provider === excludedProvider) {
      // Chỉ tới được đây khi bên gọi chọn rõ provider trùng và đó là provider duy nhất còn bật.
      if (excludedModel && sameModel(first.config.model, excludedModel)) {
        return { error: `Kiểm chứng cùng provider (${excludedProvider}) phải dùng model khác bên tạo kết quả. Chọn model khác "${excludedModel}" cho verifier.` };
      }
      return { ...first, excludedModel, sameProvider: true, notice: [first.notice, `Kiểm chứng cùng provider (${excludedProvider}) vì ${why}.`].filter(Boolean).join(" ") };
    }
    if (!first.error || !excludedProvider || explicit) return first;
    // Không có lựa chọn rõ ràng và provider khác không dùng được: chạy cùng provider thay vì báo lỗi.
    const second = await resolveExcluding(paseo, provider, model, effort, { ...internal, excludedProvider: undefined });
    if (!second.config) return first;
    if (second.config.provider !== excludedProvider) return second;
    let { config } = second;
    const notes = [second.notice, `Kiểm chứng cùng provider (${excludedProvider}) vì ${why}. ${first.error}`];
    if (excludedModel && sameModel(config.model, excludedModel)) {
      // Cùng provider thì phải khác model để giữ chút độc lập, dù provider kia bị tắt, không khả dụng hay hết quota.
      const problems = await providerProblems(paseo, disabled);
      const other = await chooseAlternative(paseo, config, options.mode ?? "auto", undefined, problems, true);
      if (other) {
        notes.push(modelSwitchNotice(config, other, `kiểm chứng cùng provider cần model khác bên tạo kết quả (${excludedModel})`));
        config = other;
      } else {
        notes.push(`Không có model khác của ${excludedProvider}, nên kiểm chứng dùng cùng model ${excludedModel}.`);
      }
    }
    return { ...second, config, excludedModel, sameProvider: true, notice: notes.filter(Boolean).join(" ") };
  }

  async function resolveExcluding(
    paseo: PaseoApi, provider?: string, model?: string, effort?: string,
    { mode = "auto", requireEffort = false, defaults, excludedProvider, disabled = new Set<string>() }: Internal = {},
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
    const callerEffort = effort;
    effort ??= useDefaults ? defaults?.effort : undefined;
    if (!provider) {
      return { error: `Cần truyền provider và model. Chọn codex hoặc claude và dùng list_models để xem model và effort hợp lệ.\n\n${workerSelection}` };
    }
    if (provider !== "codex" && provider !== "claude") {
      return { error: `Provider "${provider}" chưa được hỗ trợ. Provider hợp lệ gồm codex và claude. Dùng list_models để xem model và effort.` };
    }
    if (explicitSelection && disabled.has(provider)) {
      const enabled = Object.keys(modeIds).filter((entry) => !disabled.has(entry));
      return { error: `Provider "${provider}" đang tạm tắt trong Settings → UtraCode. Chọn provider khác (${enabled.join(", ")}). Dùng list_models với provider đó để xem model và effort.\n\n${workerSelection}` };
    }
    if (!model) return { error: `Cần truyền model cho provider ${provider}. Dùng list_models để xem model và effort.\n\n${workerSelection}` };
    if (provider === excludedProvider && !explicitSelection) {
      // Mặc định trùng provider bị loại: dùng model mặc định của provider còn lại (cùng cơ chế dự phòng của model mặc định).
      const problems = await providerProblems(paseo, disabled);
      // Provider dùng được thì thông báo nêu ID thật của mặc định bị thay.
      const models = problems.has(provider) ? [] : await listModels(paseo, provider).catch(() => []);
      const current: Selection = { provider, model: findModel(models, model)?.id ?? model, thinkingOptionId: effort ?? (requireEffort ? undefined : "medium") };
      const config = await chooseAlternative(paseo, current, mode, excludedProvider, problems);
      if (config) {
        const reason = `verifier cần provider khác reviewer (${excludedProvider})`;
        return { config, usesDefaultModel, notice: modelSwitchNotice(current, config, reason) };
      }
      return { error: `Không có provider khác reviewer (${excludedProvider}) khả dụng cho verifier.` };
    }
    // Provider chọn rõ trùng bên tạo kết quả chỉ được phép khi đó là provider duy nhất còn bật (bên gọi bọc thêm cảnh báo).
    const onlyProvider = Object.keys(modeIds).every((entry) => entry === provider || disabled.has(entry));
    if (provider === excludedProvider && !onlyProvider) {
      return { error: `Chọn provider khác reviewer cho verifier. Provider hiệu lực của cả hai là ${provider}.` };
    }

    const current: Selection = { provider, model, thinkingOptionId: effort ?? (requireEffort ? undefined : "medium") };
    const problems = usesDefaultModel ? await providerProblems(paseo, disabled) : new Map<string, string>();
    const providerProblem = problems.get(provider);
    let models: ListedModel[] = [];
    if (!providerProblem) {
      try {
        models = await listModels(paseo, provider);
      } catch (error) {
        return { error: `Không lấy được danh sách model của ${provider}. ${String(error)}` };
      }
    }
    const selected = findModel(models, model);
    const reason = providerProblem ?? (!selected ? `Model "${model}" không hợp lệ.` : undefined);
    if (usesDefaultModel && reason) {
      const config = await chooseAlternative(paseo, current, mode, excludedProvider, problems);
      if (config) return { config, usesDefaultModel, notice: modelSwitchNotice(current, config, reason) };
      const constraint = excludedProvider ? ` Verifier cần provider khác reviewer (${excludedProvider}).` : "";
      return { error: `${reason} Không tìm được model dự phòng.${constraint}` };
    }

    let { thinkingOptionId } = current;
    let notice: string | undefined;
    let supported = !!selected && !!thinkingOptionId && effortsFor(selected).includes(thinkingOptionId);
    // Tên dòng trỏ sang bản mới có thể không còn effort mặc định: đổi sang effort của bản đó. Effort bên gọi truyền rõ thì giữ nguyên lỗi.
    if (!supported && selected && selected.id !== model && callerEffort === undefined && thinkingOptionId) {
      const adapted = pickEffort(selected);
      notice = `Model ${displayModel({ provider, model: selected.id })} không hỗ trợ effort "${thinkingOptionId}", nên chạy với ${adapted ? `effort "${adapted}"` : "effort mặc định của provider"}.`;
      thinkingOptionId = adapted;
      supported = true;
    }
    if (!selected || !supported) {
      const id = selected?.id ?? model;
      const error = reason ?? (!thinkingOptionId ? `Cần truyền effort cho model "${id}".` :
        `Effort "${thinkingOptionId}" không hợp lệ cho model "${id}".`);
      const choices = models.filter((entry) => entry.isSelectable !== false)
        .map((entry) => `- ${entry.id}: ${effortsFor(entry).join(", ") || "(không có effort)"}`);
      return { error: [
        error,
        `Dùng list_models với provider "${provider}" để xem đầy đủ model và effort hợp lệ.`,
        ...(choices.length ? choices : ["(Không có model.)"]),
      ].join("\n") };
    }
    return { config: { ...current, model: selected.id, thinkingOptionId, modeId: modeIds[provider][mode] }, usesDefaultModel, notice };
  }

  return Object.assign(resolveWorkerModel, { suggestAlternative });
}

export function modelSwitchNotice(previous: Selection, next: Selection, reason: string) {
  return `Đã dùng ${displayModel(next)} thay cho ${displayModel(previous)} vì ${reason}`;
}
