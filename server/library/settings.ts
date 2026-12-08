import { disabledProviders as disabledProvidersSchema, knownProviders } from "../../shared/library.ts";
import { readContained, writeContained } from "./files.ts";

const fileName = "settings.json";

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

  // Ghi một khoá, giữ nguyên các khoá khác.
  async function save(patch: Record<string, unknown>) {
    await writeContained(dataDir, [fileName], JSON.stringify({ ...await read(), ...patch }, null, 2) + "\n", true);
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

  return { disabledProviders, saveDisabledProviders, projectMemoryEnabled, saveProjectMemoryEnabled, knownProviders };
}

export type Settings = ReturnType<typeof createSettings>;
