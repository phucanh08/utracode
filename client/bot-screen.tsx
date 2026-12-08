import { type PluginIconProps } from "@getpaseo/plugin";
import { type PluginScreenProps, type PluginSidebarItemProps, useRpc } from "@getpaseo/plugin/client";
import { SettingsSection, SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { botProfile, botStatusRpc, clearBotRpc, openBotRpc, saveBotProfileRpc, type BotRow } from "../shared/bot";
import { Busy, Button, ConfirmModal, errorText, Field, Notice, type Theme } from "./library-ui";

const statusKey = ["utracode", "bot", "status"];
const stateLabels: Record<BotRow["state"], string> = {
  waiting: "chờ bạn duyệt", error: "lỗi", finished: "xong, chưa xem", running: "đang chạy", idle: "rảnh",
};

function useBotStatus(refetchInterval?: number) {
  const status = useRpc(botStatusRpc);
  return useQuery({ queryKey: statusKey, queryFn: () => status({}), refetchInterval });
}

// Emoji của Bot làm icon sidebar; không có thì dùng icon Lucide.
function emojiIcon(icon: string) {
  return function EmojiIcon({ size }: PluginIconProps) {
    return <Text style={{ fontSize: size * 0.9, lineHeight: size }}>{icon}</Text>;
  };
}

// Dòng sidebar không có `navigation` (Paseo chỉ cấp cho màn plugin), nên bấm dòng Bot mở màn Bot kèm cờ này;
// màn Bot thấy cờ thì mở ngay chat của Bot. Cờ dùng một lần để nút Back không bị kéo lại vào chat.
let chatRequestedAt = 0;
const chatRequestTtlMs = 10_000;

function takeChatRequest() {
  const requested = chatRequestedAt > 0 && Date.now() - chatRequestedAt < chatRequestTtlMs;
  chatRequestedAt = 0;
  return requested;
}

export function BotSidebarItem({ theme, openScreen, currentScreen }: PluginSidebarItemProps) {
  const status = useBotStatus(15_000);
  const profile = status.data?.profile;
  const waiting = status.data?.needsYou.length ?? 0;
  const icon = useMemo(() => (profile?.icon ? emojiIcon(profile.icon) : "Bot"), [profile?.icon]);
  return (
    <SidebarRow
      icon={icon}
      label={profile?.name || "Bot"}
      active={currentScreen?.screenId === "bot"}
      onPress={() => {
        chatRequestedAt = Date.now();
        openScreen({ screenId: "bot" });
      }}
      trailing={(
        <Pressable
          accessibilityRole="button" accessibilityLabel={waiting ? `Trang Bot, ${waiting} agent đang chờ bạn` : "Trang Bot"}
          hitSlop={8} onPress={() => openScreen({ screenId: "bot" })}
          style={{ minWidth: 24, minHeight: 24, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ color: waiting ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {waiting ? String(waiting) : "⋯"}
          </Text>
        </Pressable>
      )}
    />
  );
}

function ProfileForm({ theme, initial, onSaved, onCancel }: { theme: Theme; initial: { name: string; icon: string }; onSaved: () => void; onCancel?: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState({} as { name?: string; icon?: string });
  const save = useRpc(saveBotProfileRpc);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async () => {
      const parsed = botProfile.safeParse(draft);
      if (!parsed.success) {
        const next: { name?: string; icon?: string } = {};
        for (const issue of parsed.error.issues) next[issue.path[0] as "name" | "icon"] ??= issue.message;
        setErrors(next);
        throw new Error("Kiểm tra lại các trường được đánh dấu.");
      }
      setErrors({});
      return save(parsed.data);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: statusKey });
      onSaved();
    },
  });
  return (
    <View style={{ gap: 12 }}>
      <Field theme={theme} label="Tên" value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} error={errors.name} placeholder="Ví dụ: Mèo" />
      <Field
        theme={theme} label="Icon (emoji, tuỳ chọn)" value={draft.icon} onChangeText={(icon) => setDraft({ ...draft, icon })}
        error={errors.icon} placeholder="🐱" hint="Để trống thì dùng icon mặc định."
      />
      {mutation.error ? <Notice theme={theme} tone="danger">{errorText(mutation.error)}</Notice> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <Button theme={theme} tone="primary" label={mutation.isPending ? "Đang lưu…" : "Lưu"} disabled={mutation.isPending} onPress={() => mutation.mutate()} />
        {onCancel ? <Button theme={theme} label="Huỷ" onPress={onCancel} /> : null}
      </View>
    </View>
  );
}

function Rows({ theme, title, empty, rows, onOpen }: { theme: Theme; title: string; empty: string; rows: readonly BotRow[]; onOpen?: (row: BotRow) => void }) {
  const { colors } = theme;
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16, fontWeight: "700" }}>{`${title} (${rows.length})`}</Text>
      {rows.length ? rows.map((row) => (
        <Pressable
          key={row.agentId} accessibilityRole="button" disabled={!onOpen} onPress={() => onOpen?.(row)}
          style={{ minHeight: 44, padding: 12, gap: 4, borderRadius: 10, borderWidth: 1, borderColor: row.state === "waiting" || row.state === "error" ? colors.statusDanger : colors.border, backgroundColor: colors.surface1 }}
        >
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{row.title}</Text>
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 13 }}>{`${stateLabels[row.state]} · ${row.cwd}`}</Text>
        </Pressable>
      )) : <Notice theme={theme}>{empty}</Notice>}
    </View>
  );
}

export function BotScreen({ theme, navigation, host }: PluginScreenProps) {
  const status = useBotStatus(5_000);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const openBot = useRpc(openBotRpc);
  const clearBot = useRpc(clearBotRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const openAgent = navigation ? (agentId: string) => navigation.openAgent({ agentId }) : undefined;
  // Đến từ dòng Bot trên sidebar: mở thẳng chat, như bấm một session trong workspace.
  const [autoChat] = useState(() => Boolean(navigation) && takeChatRequest());
  const autoStarted = useRef(false);
  const open = useMutation({
    mutationFn: (prompt?: string) => openBot(prompt ? { prompt } : {}),
    onSuccess: async ({ agentId }) => {
      await queryClient.invalidateQueries({ queryKey: statusKey });
      if (openAgent) openAgent(agentId);
      else toast.show("Client này chưa mở được agent từ plugin. Tìm Bot trong sidebar, thư mục plugin-data/utracode/bot.", { variant: "error" });
    },
  });
  const clear = useMutation({
    mutationFn: () => clearBot({}),
    onSuccess: async ({ archived }) => {
      await queryClient.invalidateQueries({ queryKey: statusKey });
      setConfirming(false);
      toast.show(archived ? "Đã bắt đầu lại. Memory vẫn giữ." : "Không có cuộc trò chuyện nào để xoá.", { variant: "success" });
    },
  });

  useEffect(() => {
    if (!autoChat || autoStarted.current) return;
    autoStarted.current = true;
    open.mutate(undefined);
  }, [autoChat, open]);

  if (autoChat && !open.isError) return <Busy theme={theme} label="Đang mở chat với Bot…" />;

  if (status.error) {
    return (
      <SettingsSection title="Bot">
        <View style={{ gap: 8 }}>
          <Notice theme={theme} tone="danger">{`Không kết nối được host ${host.label}. ${errorText(status.error)}`}</Notice>
          <Button theme={theme} label="Thử lại" onPress={() => void status.refetch()} />
        </View>
      </SettingsSection>
    );
  }
  if (!status.data) return <Busy theme={theme} label="Đang tải Bot…" />;
  const { profile, agentId, needsYou, working } = status.data;

  if (renaming) {
    return (
      <SettingsSection title="Đổi tên Bot">
        <ProfileForm theme={theme} initial={profile} onSaved={() => setRenaming(false)} onCancel={() => setRenaming(false)} />
      </SettingsSection>
    );
  }

  const name = profile.name || "Bot";
  const suggestions = [
    ...(profile.name ? [] : ["Gọi bạn là Mèo 🐱"]),
    "Có phiên nào đang chờ mình không?",
    "Tóm tắt tình hình các project giúp mình",
  ];
  return (
    <SettingsSection title={`${profile.icon ? `${profile.icon} ` : ""}${name}`}>
      <View style={{ gap: 16 }}>
        {profile.name ? null : (
          <Notice theme={theme}>
            Chào bạn 👋 Mình là trợ lý cá nhân trên host này: nhớ cách bạn làm việc, theo dõi các phiên đang chờ bạn và giao việc cho Worker. Cứ nhắn bình thường; muốn đặt tên cho mình thì nhắn kiểu "gọi bạn là Mèo 🐱".
          </Notice>
        )}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          <Button
            theme={theme} tone="primary" disabled={open.isPending}
            label={open.isPending ? "Đang mở…" : agentId ? `Chat với ${name}` : `Bắt đầu chat với ${name}`}
            onPress={() => open.mutate(undefined)}
          />
          {profile.name ? <Button theme={theme} label="Đổi tên" onPress={() => setRenaming(true)} /> : null}
          {agentId ? <Button theme={theme} tone="danger" label="Bắt đầu lại" onPress={() => { clear.reset(); setConfirming(true); }} /> : null}
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Thử nhắn</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {suggestions.map((text) => (
              <Button key={text} theme={theme} label={text} disabled={open.isPending} onPress={() => open.mutate(text)} />
            ))}
          </View>
        </View>
        {open.error ? <Notice theme={theme} tone="danger">{errorText(open.error)}</Notice> : null}
        <Rows theme={theme} title="Cần bạn" empty="Không có agent nào đang chờ bạn." rows={needsYou} onOpen={openAgent && ((row) => openAgent(row.agentId))} />
        <Rows theme={theme} title="Worker của Bot" empty="Bot chưa giao việc cho Worker nào." rows={working} onOpen={openAgent && ((row) => openAgent(row.agentId))} />
        <Notice theme={theme}>
          {`Danh sách chỉ gồm agent trên host ${host.label}. Bot đọc được phiên trên host khác khi bạn hỏi. Bot chỉ được duyệt sẵn tool đọc phiên; tạo workspace, tạo Worker, gửi prompt, duyệt quyền thì hỏi bạn hay không tuỳ mode của Bot (bypass bỏ mọi lời hỏi).`}
        </Notice>
      </View>
      <ConfirmModal
        theme={theme} open={confirming} pending={clear.isPending} title="Bắt đầu lại?"
        message="Cuộc trò chuyện hiện tại của Bot sẽ được archive. Memory của Bot vẫn giữ, lần chat sau Bot đọc lại." confirmLabel="Bắt đầu lại"
        error={clear.error ? errorText(clear.error) : undefined}
        onConfirm={() => clear.mutate()} onClose={() => setConfirming(false)}
      />
    </SettingsSection>
  );
}
