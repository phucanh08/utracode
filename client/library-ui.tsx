import { type PluginSurfaceProps, usePaseo } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsSection, SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View } from "react-native";
import type { LibrarySource } from "../shared/library";

// Thành phần giao diện dùng chung cho tab Workflows và Agents. Chỉ dùng primitive của React Native.
export type Theme = PluginSurfaceProps["theme"];
export type Layout = PluginSurfaceProps["layout"];

const touchSize = 44;
const splitWidth = 680;
const sourceLabels = { bundled: "Mặc định", custom: "Tuỳ chỉnh", repo: "Repo" };
const monospace = Platform.select({ ios: "Menlo", default: "monospace" });

export function sourceLabel(source: LibrarySource, layers: readonly LibrarySource[]) {
  return source === "custom" && layers.includes("bundled") ? "Tuỳ chỉnh · ghi đè mặc định" : sourceLabels[source];
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type ButtonProps = {
  theme: Theme;
  label: string;
  onPress: () => void;
  tone?: "primary" | "danger" | "plain";
  disabled?: boolean;
  accessibilityLabel?: string;
};

export function Button({ theme, label, onPress, tone = "plain", disabled, accessibilityLabel }: ButtonProps) {
  const { colors } = theme;
  const background = tone === "primary" ? colors.accent : colors.surface2;
  const color = tone === "primary" ? colors.accentForeground : tone === "danger" ? colors.statusDanger : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: touchSize,
        paddingHorizontal: 16,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: tone === "danger" ? colors.statusDanger : colors.border,
        backgroundColor: background,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ color, fontSize: 14, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

type FieldProps = {
  theme: Theme;
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  hint?: string;
  error?: string;
  placeholder?: string;
  readOnly?: boolean;
  multiline?: boolean;
  code?: boolean;
  minHeight?: number;
};

export function Field(props: FieldProps) {
  const { theme, label, value, onChangeText, hint, error, placeholder, readOnly, multiline, code, minHeight } = props;
  const { colors } = theme;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
      {hint ? <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{hint}</Text> : null}
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        editable={!readOnly}
        multiline={multiline}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        textAlignVertical={multiline ? "top" : "center"}
        style={{
          minHeight: minHeight ?? (multiline ? 96 : touchSize),
          maxHeight: multiline ? 520 : undefined,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: error ? colors.statusDanger : colors.border,
          backgroundColor: readOnly ? colors.surface0 : colors.surface1,
          color: colors.foreground,
          fontSize: code ? 14 : 16,
          fontFamily: code ? monospace : undefined,
        }}
      />
      {error ? <Text accessibilityLiveRegion="polite" style={{ color: colors.statusDanger, fontSize: 13 }}>{error}</Text> : null}
    </View>
  );
}

type ChoiceOption = { value: string; label: string };
type ChoiceProps = {
  theme: Theme;
  label: string;
  value: string;
  options: readonly ChoiceOption[];
  onChange: (value: string) => void;
  hint?: string;
  disabled?: boolean;
};

export function Choice({ theme, label, value, options, onChange, hint, disabled }: ChoiceProps) {
  const { colors } = theme;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
      {hint ? <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{hint}</Text> : null}
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={`${label}: ${option.label}`}
              accessibilityState={{ selected, disabled: Boolean(disabled) }}
              disabled={disabled}
              onPress={() => onChange(option.value)}
              style={{
                minHeight: touchSize,
                paddingHorizontal: 14,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: selected ? colors.surface2 : colors.surface1,
                justifyContent: "center",
                opacity: disabled && !selected ? 0.5 : 1,
              }}
            >
              <Text style={{ color: selected ? colors.foreground : colors.foregroundMuted, fontSize: 14, fontWeight: selected ? "600" : "400" }}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

type NoticeProps = { theme: Theme; tone?: "danger" | "warning" | "muted"; children: ReactNode };

export function Notice({ theme, tone = "muted", children }: NoticeProps) {
  const { colors } = theme;
  const color = tone === "danger" ? colors.statusDanger : tone === "warning" ? colors.statusWarning : colors.foregroundMuted;
  return (
    <View style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: tone === "muted" ? colors.border : color, backgroundColor: colors.surface1 }}>
      <Text accessibilityLiveRegion="polite" style={{ color: tone === "muted" ? colors.foregroundMuted : colors.foreground, fontSize: 14 }}>
        {children}
      </Text>
    </View>
  );
}

export function Badge({ theme, label, tone }: { theme: Theme; label: string; tone?: "accent" | "danger" }) {
  const { colors } = theme;
  const color = tone === "danger" ? colors.statusDanger : tone === "accent" ? colors.accent : colors.foregroundMuted;
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1, borderColor: color, alignSelf: "flex-start" }}>
      <Text style={{ color, fontSize: 12 }}>{label}</Text>
    </View>
  );
}

type ConfirmProps = {
  theme: Theme;
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  pending: boolean;
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
};

export function ConfirmModal({ theme, open, title, message, confirmLabel, pending, error, onConfirm, onClose }: ConfirmProps) {
  return (
    <Modal title={title} open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Modal.Content>
        <Text style={{ color: theme.colors.foreground, fontSize: 15 }}>{message}</Text>
        {error ? <Notice theme={theme} tone="danger">{error}</Notice> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 12 }}>
          <Button theme={theme} label="Huỷ" onPress={onClose} disabled={pending} />
          <Button theme={theme} label={pending ? "Đang xử lý…" : confirmLabel} tone="danger" onPress={onConfirm} disabled={pending} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function Busy({ theme, label }: { theme: Theme; label: string }) {
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12 }}>
      <ActivityIndicator color={theme.colors.accent} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>{label}</Text>
    </View>
  );
}

export type ShellItem = {
  key: string;
  title: string;
  subtitle: string;
  source: LibrarySource;
  layers: readonly LibrarySource[];
  tag?: string;
  error?: string;
};

type ShellProps = {
  theme: Theme;
  layout: Layout;
  title: string;
  info: string;
  createLabel: string;
  emptyText: string;
  workspaceId: string;
  onWorkspaceChange: (workspaceId: string) => void;
  items?: readonly ShellItem[];
  loading: boolean;
  error?: string;
  onRetry: () => void;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onCreate: () => void;
  detailOpen: boolean;
  // Form đang có thay đổi chưa lưu. Shell hỏi lại trước khi rời form.
  dirty: boolean;
  onBack: () => void;
  // Thông báo hiển thị phía trên danh sách, chỉ khi đang ở màn danh sách.
  banner?: ReactNode;
  children: ReactNode;
};
type Action = () => void;

// Màn rộng hiển thị danh sách cạnh chi tiết. Màn hẹp chuyển từ danh sách sang chi tiết và có nút quay lại.
export function LibraryShell(props: ShellProps) {
  const { theme, layout, items, selectedKey, detailOpen } = props;
  const { colors } = theme;
  const paseo = usePaseo();
  const [width, setWidth] = useState(0);
  const [pending, setPending] = useState(null as { run: Action } | null);
  const split = !layout.compact && width >= splitWidth;
  const guard = (action: Action) => {
    if (props.dirty) setPending({ run: action });
    else action();
  };
  const workspaces = useQuery({
    queryKey: ["utracode", "workspaces"],
    queryFn: async () => (await paseo.workspaces.list()).entries,
  });
  const workspaceOptions = [
    { label: "Không chọn (chỉ host)", value: "" },
    ...(workspaces.data ?? []).map((workspace) => ({
      label: `${workspace.projectDisplayName} · ${workspace.title ?? workspace.name}`,
      value: workspace.id,
    })),
  ];

  const list = (
    <View style={{ gap: 8, width: split ? 280 : undefined }}>
      <Button theme={theme} label={props.createLabel} tone="primary" onPress={() => guard(props.onCreate)} />
      {props.loading ? <Busy theme={theme} label="Đang tải danh sách…" /> : null}
      {props.error ? (
        <View style={{ gap: 8 }}>
          <Notice theme={theme} tone="danger">{`Không tải được danh sách. ${props.error}`}</Notice>
          <Button theme={theme} label="Thử lại" onPress={props.onRetry} />
        </View>
      ) : null}
      {items && items.length === 0 ? <Notice theme={theme}>{props.emptyText}</Notice> : null}
      {(items ?? []).map((item) => {
        const selected = item.key === selectedKey;
        return (
          <Pressable
            key={item.key}
            accessibilityRole="button"
            accessibilityLabel={`${item.title}, ${sourceLabel(item.source, item.layers)}`}
            accessibilityState={{ selected }}
            onPress={() => guard(() => props.onSelect(item.key))}
            style={{
              minHeight: touchSize,
              padding: 12,
              gap: 6,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.surface2 : colors.surface1,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{item.title}</Text>
            {item.subtitle ? (
              <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 13 }}>{item.subtitle}</Text>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Badge theme={theme} label={sourceLabel(item.source, item.layers)} tone={item.source === "bundled" ? undefined : "accent"} />
              {item.tag ? <Badge theme={theme} label={item.tag} /> : null}
              {item.error ? <Badge theme={theme} label="Lỗi" tone="danger" /> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );

  const detail = detailOpen ? (
    <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
      {split ? null : <Button theme={theme} label="‹ Quay lại danh sách" onPress={() => guard(props.onBack)} />}
      {props.children}
    </View>
  ) : split ? (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Notice theme={theme}>Chọn một mục trong danh sách để xem chi tiết.</Notice>
    </View>
  ) : null;

  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ alignSelf: "stretch", width: "100%" }}>
      <SettingsSection title={props.title}>
        <View style={{ gap: 12 }}>
        {split || !detailOpen ? <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{props.info}</Text> : null}
        {split || !detailOpen ? props.banner : null}
        {split || !detailOpen ? (
          <SettingsCard>
            <SettingsSelect
              label="Lớp repo"
              hint="Chọn workspace để xem thêm các mục trong .utracode của repo. Lớp này chỉ đọc."
              value={props.workspaceId}
              options={workspaceOptions}
              onValueChange={(next) => guard(() => props.onWorkspaceChange(next))}
            />
          </SettingsCard>
        ) : null}
        {split ? (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
            {list}
            {detail}
          </View>
        ) : (detail ?? list)}
        </View>
      </SettingsSection>
      <ConfirmModal
        theme={theme} open={pending !== null} pending={false} title="Bỏ thay đổi chưa lưu?"
        message="Các thay đổi trong form sẽ mất nếu rời đi lúc này." confirmLabel="Bỏ thay đổi"
        onConfirm={() => { pending?.run(); setPending(null); }} onClose={() => setPending(null)}
      />
    </View>
  );
}
