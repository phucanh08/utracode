import { disabledProviders as disabledProvidersSchema, knownProviders } from "../../shared/library.ts";
import { readContained, writeContained } from "./files.ts";

const fileName = "settings.json";
const maxBotName = 40;
const maxBotIcon = 16;
const maxBotAgents = 100;

export type BotProfile = { name: string; icon: string };

// Cài đặt toàn host của plugin, lưu cạnh workflows/ và agents/ trong plugin-data/utracode/.
export function createSettings(dataDir: string) {
  // Đọc mỗi lần để bật/tắt có hiệu lực ngay, không cần khởi động lại. Tệp lỗi coi như rỗng (mọi giá trị mặc định).
  async function read(): Promise<Record<string, unknown>> {
    try {
      const text = await readContained(dataDir, [fileName]);
      const value: unknown = text ? JSON.parse(text) : {};
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }

  // Ghi một khoá, giữ nguyên các khoá khác. Tuần tự hoá đọc–gộp–ghi để hai lượt lưu đồng thời không làm mất khoá của nhau.
  let queue: Promise<unknown> = Promise.resolve();
  function save(patch: Record<string, unknown>) {
    const run = async () => {
      await writeContained(dataDir, [fileName], JSON.stringify({ ...await read(), ...patch }, null, 2) + "\n", true);
    };
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }

  async function disabledProviders(): Promise<string[]> {
    const parsed = disabledProvidersSchema.safeParse((await read()).disabledProviders ?? []);
    return parsed.success ? parsed.data : [];
  }

  async function saveDisabledProviders(list: readonly string[]) {
    const parsed = disabledProvidersSchema.parse([...new Set(list)]);
    await save({ disabledProviders: parsed });
    return parsed as string[];
  }

  // Project memory bật mặc định; chỉ `false` mới tắt.
  async function projectMemoryEnabled() {
    return (await read()).projectMemory !== false;
  }

  async function saveProjectMemoryEnabled(enabled: boolean) {
    await save({ projectMemory: enabled });
    return enabled;
  }

  // Tự chạy tiếp Main và Bot sau khi hết giới hạn hoặc API lỗi: bật mặc định; chỉ `false` mới tắt.
  async function autoResumeEnabled() {
    return (await read()).autoResume !== false;
  }

  async function saveAutoResumeEnabled(enabled: boolean) {
    await save({ autoResume: enabled });
    return enabled;
  }

  // Tên và icon (emoji) của Bot; tên rỗng nghĩa là chưa onboarding.
  async function botProfile(): Promise<BotProfile> {
    const value = (await read()).bot as Partial<BotProfile> | undefined;
    return {
      name: typeof value?.name === "string" ? value.name.trim().slice(0, maxBotName) : "",
      icon: typeof value?.icon === "string" ? value.icon.trim().slice(0, maxBotIcon) : "",
    };
  }

  async function saveBotProfile(profile: BotProfile) {
    const next = { name: profile.name.trim().slice(0, maxBotName), icon: profile.icon.trim().slice(0, maxBotIcon) };
    await save({ bot: next });
    return next;
  }

  // ID các agent Bot do bot.open tạo: nguồn nhận dạng Bot duy nhất (metadata do client đặt được nên không đủ).
  async function botAgentIds(): Promise<string[]> {
    const value = (await read()).botAgents;
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  }

  // Giữ 100 ID gần nhất: đủ để "Worker của Bot" theo được các Bot đã bắt đầu lại.
  function addBotAgentId(id: string) {
    let added: string[] = [];
    const run = async () => {
      added = [...(await botAgentIds()).filter((entry) => entry !== id), id].slice(-maxBotAgents);
      await writeContained(dataDir, [fileName], JSON.stringify({ ...await read(), botAgents: added }, null, 2) + "\n", true);
    };
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next.then(() => added);
  }

  // Gỡ ID khi tạo Bot thất bại, để danh sách chỉ giữ ID của Bot thật.
  function removeBotAgentId(id: string) {
    const run = async () => {
      const kept = (await botAgentIds()).filter((entry) => entry !== id);
      await writeContained(dataDir, [fileName], JSON.stringify({ ...await read(), botAgents: kept }, null, 2) + "\n", true);
    };
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }

  return {
    disabledProviders, saveDisabledProviders, projectMemoryEnabled, saveProjectMemoryEnabled, autoResumeEnabled, saveAutoResumeEnabled,
    botProfile, saveBotProfile, botAgentIds, addBotAgentId, removeBotAgentId, knownProviders,
  };
}

export type Settings = ReturnType<typeof createSettings>;
