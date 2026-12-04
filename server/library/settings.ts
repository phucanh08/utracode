import { disabledProviders as disabledProvidersSchema, knownProviders } from "../../shared/library.ts";
import { readContained, writeContained } from "./files.ts";

const fileName = "settings.json";

// Cài đặt toàn host của plugin, lưu cạnh workflows/ và agents/ trong plugin-data/utracode/.
export function createSettings(dataDir: string) {
  // Đọc mỗi lần để bật/tắt có hiệu lực ngay, không cần khởi động lại. Tệp lỗi hoặc không hợp lệ coi như không tắt gì.
  async function disabledProviders(): Promise<string[]> {
    try {
      const text = await readContained(dataDir, [fileName]);
      if (!text) return [];
      const parsed = disabledProvidersSchema.safeParse((JSON.parse(text) as { disabledProviders?: unknown }).disabledProviders ?? []);
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }

  async function saveDisabledProviders(list: readonly string[]) {
    const parsed = disabledProvidersSchema.parse([...new Set(list)]);
    await writeContained(dataDir, [fileName], JSON.stringify({ disabledProviders: parsed }, null, 2) + "\n", true);
    return parsed as string[];
  }

  return { disabledProviders, saveDisabledProviders, knownProviders };
}

export type Settings = ReturnType<typeof createSettings>;
