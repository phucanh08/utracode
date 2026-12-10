import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { autoResumeStatusRpc, type AutoResumeWait, cancelAutoResumeRpc, saveAutoResumeRpc } from "../shared/auto-resume";
import { Busy, Button, errorText, Notice, type Theme } from "./library-ui";

const queryKey = ["utracode", "auto-resume"];
const reasons = { limit: "Hết giới hạn sử dụng", transient: "API lỗi tạm thời" };

function resumeLabel({ phase, resumeAt }: AutoResumeWait) {
  if (phase === "sent") return "Đang chạy tiếp";
  const time = new Date(resumeAt);
  if (time.getTime() <= Date.now()) return "Chạy tiếp khi agent rảnh";
  return `Chạy tiếp lúc ${time.toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}`;
}

type RowProps = { theme: Theme; wait: AutoResumeWait; pending: boolean; onCancel: () => void };

function WaitRow({ theme, wait, pending, onCancel }: RowProps) {
  const { colors } = theme;
  const title = wait.title || wait.agentId;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <View style={{ flex: 1, minWidth: 200, gap: 4 }}>
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{title}</Text>
        <Text style={{ color: colors.foreground, fontSize: 13 }}>{`${reasons[wait.kind]} · ${resumeLabel(wait)}`}</Text>
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 13 }}>{wait.error}</Text>
      </View>
      <Button theme={theme} label="Bỏ chờ" accessibilityLabel={`Bỏ chờ ${title}`} disabled={pending} onPress={onCancel} />
    </View>
  );
}

export function AutoResumeSettings({ theme }: PluginSurfaceProps) {
  const load = useRpc(autoResumeStatusRpc);
  const save = useRpc(saveAutoResumeRpc);
  const cancel = useRpc(cancelAutoResumeRpc);
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey, queryFn: () => load({}), refetchInterval: 10_000 });
  const onSuccess = (next: Awaited<ReturnType<typeof load>>) => queryClient.setQueryData(queryKey, next);
  const toggle = useMutation({ mutationFn: (enabled: boolean) => save({ enabled }), onSuccess });
  const drop = useMutation({ mutationFn: (id: string) => cancel({ id }), onSuccess });
  return (
    <SettingsSection title="Tự chạy tiếp" info="Áp dụng cho Main và Bot trên host này. Worker do agent đã tạo ra nó quyết định.">
      <View style={{ gap: 12 }}>
        <SettingsCard>
          <SettingsSwitch
            label="Tự chạy tiếp Main và Bot"
            hint="Khi lượt dừng vì hết giới hạn 5 giờ, giới hạn tuần hoặc API lỗi tạm thời, UtraCode nhắn agent làm tiếp lúc giới hạn mở lại hoặc đến hạn thử lại. Tắt thì bỏ mọi agent đang chờ."
            value={status.data?.enabled ?? true}
            disabled={!status.data || toggle.isPending}
            error={toggle.error ? errorText(toggle.error) : null}
            onValueChange={(enabled) => toggle.mutate(enabled)}
          />
        </SettingsCard>
        {status.error ? <Notice theme={theme} tone="danger">{`Không tải được danh sách đang chờ. ${errorText(status.error)}`}</Notice> : null}
        {drop.error ? <Notice theme={theme} tone="danger">{`Chưa bỏ chờ được. ${errorText(drop.error)}`}</Notice> : null}
        {status.isLoading ? <Busy theme={theme} label="Đang tải danh sách…" /> : null}
        {status.data?.enabled && !status.data.waits.length ? <Notice theme={theme}>Không có agent nào đang chờ.</Notice> : null}
        {status.data?.waits.map((wait) => (
          <WaitRow key={wait.id} theme={theme} wait={wait} pending={drop.isPending} onCancel={() => drop.mutate(wait.id)} />
        ))}
      </View>
    </SettingsSection>
  );
}
