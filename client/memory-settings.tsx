import { type PluginSurfaceProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  deleteMemoryTopicRpc, listMemoryRpc, memorySettingsRpc, memoryTopicDraft, readMemoryTopicRpc, saveMemoryNotesRpc,
  saveMemorySettingsRpc, saveMemoryTopicRpc, type MemoryTopicEntry,
} from "../shared/memory";
import { Badge, Busy, Button, ConfirmModal, errorText, Field, Notice, type Layout, type Theme } from "./library-ui";

const queryRoot = ["utracode", "memory"];
type Draft = { file: string; name: string; description: string; metadata: string; body: string };
type Errors = { [field: string]: string | undefined };
const emptyDraft: Draft = { file: "", name: "", description: "", metadata: "", body: "" };

function parseDraft(draft: Draft) {
  let metadata: unknown;
  if (draft.metadata.trim()) {
    try {
      metadata = JSON.parse(draft.metadata);
    } catch {
      return { success: false as const, errors: { metadata: "Metadata phải là JSON object, ví dụ {\"type\": \"decision\"}." } };
    }
  }
  const parsed = memoryTopicDraft.safeParse({ ...draft, metadata });
  if (parsed.success) return { success: true as const, data: parsed.data };
  const errors: Errors = {};
  for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
  return { success: false as const, errors };
}

function MemoryToggle({ theme }: { theme: Theme }) {
  const load = useRpc(memorySettingsRpc);
  const save = useRpc(saveMemorySettingsRpc);
  const queryClient = useQueryClient();
  const key = [...queryRoot, "settings"];
  const settings = useQuery({ queryKey: key, queryFn: () => load({}), refetchOnWindowFocus: false });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => save({ enabled }),
    onSuccess: (saved) => queryClient.setQueryData(key, saved),
  });
  if (settings.error) return <Notice theme={theme} tone="danger">{`Không tải được cài đặt memory. ${errorText(settings.error)}`}</Notice>;
  return (
    <SettingsCard>
      <SettingsSwitch
        label="Project memory cho agent"
        hint="Bật thì mọi agent có workspace nhận ghi chú và header topic của project, và có tool đọc/ghi memory. Có hiệu lực ở lần mở phiên sau."
        value={settings.data?.enabled ?? true}
        disabled={!settings.data || toggle.isPending}
        error={toggle.error ? errorText(toggle.error) : null}
        onValueChange={(enabled) => toggle.mutate(enabled)}
      />
    </SettingsCard>
  );
}

function NotesEditor({ theme, workspaceId, notes }: { theme: Theme; workspaceId: string; notes: string }) {
  const [draft, setDraft] = useState(notes);
  const save = useRpc(saveMemoryNotesRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: () => save({ workspaceId, notes: draft }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      toast.show("Đã lưu ghi chú.", { variant: "success" });
    },
  });
  return (
    <View style={{ gap: 8 }}>
      <Field
        theme={theme} label="Ghi chú (MEMORY.md)" value={draft} onChangeText={setDraft} multiline code
        hint="Phần ghi chú ngắn ở đầu MEMORY.md. Danh sách topic do plugin tự sinh, không cần viết."
      />
      {mutation.error ? <Notice theme={theme} tone="danger">{errorText(mutation.error)}</Notice> : null}
      <Button
        theme={theme} tone="primary" label={mutation.isPending ? "Đang lưu…" : "Lưu ghi chú"}
        disabled={mutation.isPending || draft === notes} onPress={() => mutation.mutate()}
      />
    </View>
  );
}

type EditorProps = { theme: Theme; layout: Layout; workspaceId: string; initial: Draft; existing: boolean; onDone: (file: string | null) => void };

function TopicEditor({ theme, layout, workspaceId, initial, existing, onDone }: EditorProps) {
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState({} as Errors);
  const [confirming, setConfirming] = useState(false);
  const saveTopic = useRpc(saveMemoryTopicRpc);
  const deleteTopic = useRpc(deleteMemoryTopicRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const save = useMutation({
    mutationFn: async () => {
      const parsed = parseDraft(draft);
      if (!parsed.success) {
        setErrors(parsed.errors);
        throw new Error("Kiểm tra lại các trường được đánh dấu.");
      }
      setErrors({});
      return saveTopic({ workspaceId, topic: parsed.data, create: !existing });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      toast.show("Đã lưu topic.", { variant: "success" });
      onDone(draft.file.trim());
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteTopic({ workspaceId, file: draft.file }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      setConfirming(false);
      toast.show("Đã xoá topic.", { variant: "success" });
      onDone(null);
    },
  });
  return (
    <View style={{ gap: 12 }}>
      <Field
        theme={theme} label="Tệp" value={draft.file} onChangeText={(file) => set({ file })} error={errors.file}
        readOnly={existing} placeholder="decisions.md"
      />
      <Field theme={theme} label="Tên" value={draft.name} onChangeText={(name) => set({ name })} error={errors.name} />
      <Field
        theme={theme} label="Mô tả" value={draft.description} onChangeText={(description) => set({ description })}
        error={errors.description} hint="Một dòng, đủ cụ thể để agent biết khi nào cần đọc topic này."
      />
      <Field
        theme={theme} label="Metadata (JSON, tuỳ chọn)" value={draft.metadata} onChangeText={(metadata) => set({ metadata })}
        error={errors.metadata} code placeholder={'{"type": "decision"}'}
      />
      <Field
        theme={theme} label="Nội dung" value={draft.body} onChangeText={(body) => set({ body })} error={errors.body}
        multiline code minHeight={layout.compact ? 200 : 280}
      />
      {save.error ? <Notice theme={theme} tone="danger">{errorText(save.error)}</Notice> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <Button theme={theme} tone="primary" label={save.isPending ? "Đang lưu…" : "Lưu"} disabled={save.isPending} onPress={() => save.mutate()} />
        <Button theme={theme} label="Đóng" disabled={save.isPending} onPress={() => onDone(existing ? draft.file : null)} />
        {existing ? <Button theme={theme} tone="danger" label="Xoá" onPress={() => { remove.reset(); setConfirming(true); }} /> : null}
      </View>
      <ConfirmModal
        theme={theme} open={confirming} pending={remove.isPending} title="Xoá topic?"
        message={`Tệp "${draft.file}" sẽ bị xoá khỏi memory của project. Thao tác này không hoàn tác được.`} confirmLabel="Xoá"
        error={remove.error ? errorText(remove.error) : undefined}
        onConfirm={() => remove.mutate()} onClose={() => setConfirming(false)}
      />
    </View>
  );
}

function TopicDetail({ theme, layout, workspaceId, file, onDone }: { theme: Theme; layout: Layout; workspaceId: string; file: string; onDone: (file: string | null) => void }) {
  const read = useRpc(readMemoryTopicRpc);
  const topic = useQuery({
    queryKey: [...queryRoot, "topic", workspaceId, file],
    queryFn: () => read({ workspaceId, file }),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (topic.error) return <Notice theme={theme} tone="danger">{`Không đọc được topic. ${errorText(topic.error)}`}</Notice>;
  if (!topic.data) return <Busy theme={theme} label="Đang tải topic…" />;
  const data = topic.data;
  const initial: Draft = data.status === "ok"
    ? { file, name: data.name, description: data.description, metadata: data.metadata ? JSON.stringify(data.metadata) : "", body: data.body }
    : { ...emptyDraft, file, body: data.body };
  return (
    <View style={{ gap: 8 }}>
      {data.status === "invalid" ? <Notice theme={theme} tone="danger">{`Header lỗi: ${data.problem}. Điền lại tên và mô tả rồi lưu.`}</Notice> : null}
      <TopicEditor key={file} theme={theme} layout={layout} workspaceId={workspaceId} initial={initial} existing onDone={onDone} />
    </View>
  );
}

function TopicRow({ theme, topic, onPress }: { theme: Theme; topic: MemoryTopicEntry; onPress: () => void }) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="button" onPress={onPress}
      style={{ minHeight: 44, padding: 12, gap: 4, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
    >
      <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>{topic.status === "ok" ? topic.name : topic.file}</Text>
      <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 13 }}>
        {topic.status === "ok" ? `${topic.file} · ${topic.description}` : topic.problem}
      </Text>
      {topic.status === "invalid" ? <Badge theme={theme} label="Lỗi" tone="danger" /> : null}
    </Pressable>
  );
}

function ProjectMemory({ theme, layout, workspaceId }: { theme: Theme; layout: Layout; workspaceId: string }) {
  const [selected, setSelected] = useState(null as string | null);
  const [creating, setCreating] = useState(false);
  const list = useRpc(listMemoryRpc);
  const memory = useQuery({ queryKey: [...queryRoot, "list", workspaceId], queryFn: () => list({ workspaceId }) });
  const done = (file: string | null) => { setCreating(false); setSelected(file); };
  if (memory.error) {
    return (
      <View style={{ gap: 8 }}>
        <Notice theme={theme} tone="danger">{`Không đọc được memory. ${errorText(memory.error)}`}</Notice>
        <Button theme={theme} label="Thử lại" onPress={() => void memory.refetch()} />
      </View>
    );
  }
  if (!memory.data) return <Busy theme={theme} label="Đang tải memory…" />;
  if (creating) return <TopicEditor theme={theme} layout={layout} workspaceId={workspaceId} initial={emptyDraft} existing={false} onDone={done} />;
  if (selected) {
    return (
      <View style={{ gap: 12 }}>
        <Button theme={theme} label="‹ Quay lại danh sách" onPress={() => setSelected(null)} />
        <TopicDetail theme={theme} layout={layout} workspaceId={workspaceId} file={selected} onDone={done} />
      </View>
    );
  }
  const { dir, notes, topics } = memory.data;
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{`Thư mục: ${dir}`}</Text>
      <NotesEditor key={notes ?? ""} theme={theme} workspaceId={workspaceId} notes={notes ?? ""} />
      <Button theme={theme} tone="primary" label="Tạo topic" onPress={() => setCreating(true)} />
      {topics.length ? topics.map((topic) => (
        <TopicRow key={topic.file} theme={theme} topic={topic} onPress={() => setSelected(topic.file)} />
      )) : <Notice theme={theme}>Memory chưa có topic nào.</Notice>}
    </View>
  );
}

export function MemorySettings({ theme, layout }: PluginSurfaceProps) {
  const paseo = usePaseo();
  const [workspaceId, setWorkspaceId] = useState("");
  const workspaces = useQuery({
    queryKey: ["utracode", "workspaces"],
    queryFn: async () => (await paseo.workspaces.list()).entries,
  });
  // Mọi workspace của một project dùng chung memory ở root checkout: mỗi project một lựa chọn.
  const projects = new Map<string, { label: string; value: string }>();
  for (const workspace of workspaces.data ?? []) {
    if (!projects.has(workspace.projectId)) projects.set(workspace.projectId, { label: workspace.projectDisplayName, value: workspace.id });
  }
  return (
    <SettingsSection title="Memory" info="Memory dùng chung của từng project, lưu ở .utracode/memory trong root checkout. Lần ghi đầu tạo .gitignore trong thư mục đó để memory không vào git; .gitignore có sẵn được giữ nguyên.">
      <View style={{ gap: 12 }}>
        <MemoryToggle theme={theme} />
        <SettingsCard>
          <SettingsSelect
            label="Project" hint="Chọn project để xem và sửa memory."
            value={workspaceId} options={[{ label: "Chưa chọn", value: "" }, ...projects.values()]}
            onValueChange={setWorkspaceId}
          />
        </SettingsCard>
        {workspaces.error ? <Notice theme={theme} tone="danger">{`Không tải được danh sách workspace. ${errorText(workspaces.error)}`}</Notice> : null}
        {workspaceId ? <ProjectMemory key={workspaceId} theme={theme} layout={layout} workspaceId={workspaceId} /> : null}
      </View>
    </SettingsSection>
  );
}
