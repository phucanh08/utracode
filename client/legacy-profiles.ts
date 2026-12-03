import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { scanLegacyProfiles, type KnownDefinition, type LegacyScan } from "../shared/legacy-profiles";

type ConfigApi = Pick<PluginPaseoApi, "config">["config"];

export async function detectLegacyProfiles(config: ConfigApi, definitions: readonly KnownDefinition[]): Promise<LegacyScan> {
  const { config: current } = await config.get();
  return scanLegacyProfiles(current.agentProfiles ?? [], definitions);
}

// Đọc lại config ngay trước khi ghi để không xoá nhầm profile vừa bị người dùng sửa ở nơi khác.
export async function removeLegacyProfiles(config: ConfigApi, definitions: readonly KnownDefinition[]) {
  const { config: current } = await config.get();
  const existing = current.agentProfiles ?? [];
  const { removable } = scanLegacyProfiles(existing, definitions);
  if (!removable.length) return 0;
  const drop = new Set(removable);
  await config.patch({ agentProfiles: existing.filter(({ id }) => !drop.has(id)) });
  return removable.length;
}
