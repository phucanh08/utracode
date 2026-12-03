import { type PluginClientContext, type PluginSurfaceProps, usePaseo } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { Text } from "react-native";
import { installProfiles } from "./client/profiles";

function ProfileSettings({ theme }: PluginSurfaceProps) {
  const paseo = usePaseo();
  const install = useMutation({ mutationFn: () => installProfiles(paseo.config) });

  return (
    <SettingsSection title="Profile agent">
      <SettingsCard>
        <SettingsRow label="WorkFlow Maker" hint="Tìm hoặc tạo workflow phù hợp với task." />
        <SettingsRow label="Agent chuyên trách" hint="Mỗi workflow mặc định có một agent riêng." />
        <SettingsAction
          label="Cập nhật profile trên host này"
          actionLabel={install.isPending ? "Đang cập nhật…" : "Cập nhật profile"}
          disabled={install.isPending}
          onPress={() => install.mutate()}
          error={install.error?.message}
        />
      </SettingsCard>
      {install.isSuccess && (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>
          Đã cập nhật các profile agent trên host này.
        </Text>
      )}
    </SettingsSection>
  );
}

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "profiles",
    title: "Profile agent",
    icon: "Users",
    Component: ProfileSettings,
  });
}
