import { workerHandoff } from "./agent-profiles.generated.ts";

// Plugin từng cài agent thành profile trên host. Mô hình hiện tại không dùng profile nữa,
// nên cần nhận diện đúng profile do plugin sinh ra để người dùng gỡ mà không đụng profile của họ.
export const legacyProfileIds = ["worker", "utracode-worker", "utracode-lead"] as const;

export type HostProfile = { id: string; name?: string; systemPrompt?: string };
export type KnownDefinition = { id: string; systemPrompt: string };
export type KeptProfile = { id: string; reason: string };
export type LegacyScan = { removable: string[]; kept: KeptProfile[] };

// Tiêu đề và đoạn mở đầu của prompt định nghĩa. Profile cũ luôn bắt đầu bằng phần này,
// kể cả khi phần handoff/delegation phía sau đã đổi qua các phiên bản plugin.
function opening(systemPrompt: string) {
  return systemPrompt.split("\n\n").slice(0, 2).join("\n\n");
}

function hasPluginSignature(prompt: string, definitions: readonly KnownDefinition[]) {
  return definitions.some(({ systemPrompt }) => prompt.startsWith(opening(systemPrompt))) ||
    prompt.includes(workerHandoff);
}

// Một profile bị gỡ khi vừa có ID thuộc tập agent của plugin vừa mang dấu hiệu prompt do plugin sinh ra.
export function scanLegacyProfiles(
  profiles: readonly HostProfile[],
  definitions: readonly KnownDefinition[],
): LegacyScan {
  const knownIds = new Set([...definitions.map(({ id }) => id), ...legacyProfileIds]);
  const result: LegacyScan = { removable: [], kept: [] };
  for (const { id, systemPrompt } of profiles) {
    if (!knownIds.has(id)) continue;
    const known = definitions.filter((definition) => definition.id === id);
    if (typeof systemPrompt === "string" && hasPluginSignature(systemPrompt, known)) {
      result.removable.push(id);
    } else {
      result.kept.push({
        id,
        reason: "trùng ID với agent của plugin nhưng system prompt đã khác, nên có thể do bạn tự tạo hoặc sửa.",
      });
    }
  }
  return result;
}
