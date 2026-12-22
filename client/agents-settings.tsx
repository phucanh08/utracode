import { type PluginSurfaceProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  agentDefinition, agentDefinitionsRpc, deleteAgentRpc, getAgentRpc, knownProviders, listAgentsRpc, providerSettingsRpc,
  saveAgentRpc, saveProviderSettingsRpc,
  type AgentDetail, type AgentSummary,
} from "../shared/library";
import {
  Badge, Busy, Button, Choice, ConfirmModal, errorText, Field, LibraryShell, Notice, sourceLabel,
  type Layout, type Theme,
} from "./library-ui";
import { detectLegacyProfiles, removeLegacyProfiles } from "./legacy-profiles";

type Draft = { id: string; name: string; notes: string; mode: string; provider: string; model: string; effort: string; tools: string; disallowedTools: string; systemPrompt: string };
type Errors = { [field: string]: string | undefined };

const queryRoot = ["utracode", "agents"];
const emptyDraft: Draft = { id: "", name: "", notes: "", mode: "auto", provider: "", model: "", effort: "", tools: "", disallowedTools: "", systemPrompt: "" };
const modeOptions = [
  { value: "default", label: "default" },
  { value: "auto", label: "auto" },
  { value: "bypass", label: "bypass" },
];

function toDraft(agent: AgentDetail): Draft {
  const { id, name, notes, mode, provider = "", model = "", effort = "", systemPrompt } = agent;
  return { id, name, notes, mode, provider, model, effort, systemPrompt, tools: agent.tools.join("\n"), disallowedTools: agent.disallowedTools.join("\n") };
}

function parseDraft(draft: Draft) {
  return agentDefinition.safeParse({
    ...draft,
    provider: draft.provider || undefined,
    model: draft.model.trim() || undefined,
    effort: draft.effort.trim() || undefined,
    // Mỗi dòng là một công cụ vì tên công cụ có thể chứa dấu phẩy.
    tools: draft.tools.split("\n").map((tool) => tool.trim()).filter(Boolean),
    disallowedTools: draft.disallowedTools.split("\n").map((tool) => tool.trim()).filter(Boolean),
  });
}

// Plugin từng cài agent thành profile trên host. Mô hình mới không dùng profile nên cho phép gỡ chúng.
function LegacyProfilesBanner({ theme }: { theme: Theme }) {
  const paseo = usePaseo();
  const toast = useToast();
  const loadDefinitions = useRpc(agentDefinitionsRpc);
  const queryClient = useQueryClient();
  const scan = useQuery({
    queryKey: [...queryRoot, "legacy-profiles"],
    queryFn: async () => detectLegacyProfiles(paseo.config, (await loadDefinitions({})).definitions),
    refetchOnWindowFocus: false,
  });
  const remove = useMutation({
    mutationFn: async () => removeLegacyProfiles(paseo.config, (await loadDefinitions({})).definitions),
    onSuccess: async (count) => {
      await queryClient.invalidateQueries({ queryKey: [...queryRoot, "legacy-profiles"] });
      toast.show(`Đã gỡ ${count} profile UtraCode cũ khỏi host.`, { variant: "success" });
    },
  });
  const { removable = [], kept = [] } = scan.data ?? {};
  if (!removable.length && !kept.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {removable.length ? (
        <>
          <Notice theme={theme} tone="warning">
            {`Host còn ${removable.length} profile agent do UtraCode cài trước đây (${removable.join(", ")}). UtraCode nay đọc cấu hình từ định nghĩa agent.`}
          </Notice>
          <Button
            theme={theme} tone="danger" disabled={remove.isPending}
            label={remove.isPending ? "Đang gỡ…" : "Gỡ profile UtraCode cũ khỏi host"}
            onPress={() => remove.mutate()}
          />
          {remove.error ? <Notice theme={theme} tone="danger">{errorText(remove.error)}</Notice> : null}
        </>
      ) : null}
      {kept.length ? (
        <Notice theme={theme}>
          {`Giữ nguyên: ${kept.map(({ id, reason }) => `${id} (${reason})`).join(" ")}`}
        </Notice>
      ) : null}
    </View>
  );
}

// Tạm tắt provider (D9): lưu trên host, có hiệu lực ngay cho lần chọn model tiếp theo. Luôn phải còn một provider.
function ProviderToggles({ theme }: { theme: Theme }) {
  const loadSettings = useRpc(providerSettingsRpc);
  const saveSettings = useRpc(saveProviderSettingsRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const key = [...queryRoot, "providers"];
  const settings = useQuery({ queryKey: key, queryFn: () => loadSettings({}), refetchOnWindowFocus: false });
  const save = useMutation({
    mutationFn: (disabledProviders: string[]) => saveSettings({ disabledProviders: disabledProviders as never }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(key, saved);
      toast.show(saved.disabledProviders.length ? `Đang tắt: ${saved.disabledProviders.join(", ")}.` : "Đã bật mọi provider.", { variant: "success" });
    },
  });
  if (settings.error) return <Notice theme={theme} tone="danger">{`Không tải được cấu hình provider. ${errorText(settings.error)}`}</Notice>;
  if (!settings.data) return <Busy theme={theme} label="Đang tải provider…" />;
  const disabled = settings.data.disabledProviders;
  return (
    <View style={{ gap: 8 }}>
      <Notice theme={theme}>
        Provider tạm tắt: agent mặc định dùng provider này tự chuyển sang provider còn lại, chọn rõ provider đã tắt thì báo lỗi. Cần giữ ít nhất một provider.
      </Notice>
      {knownProviders.map((provider) => {
        const off = disabled.includes(provider);
        const last = !off && disabled.length >= knownProviders.length - 1;
        return (
          <Button
            key={provider} theme={theme} tone={off ? "danger" : "plain"} disabled={save.isPending || last}
            label={off ? `${provider}: đang tắt · bấm để bật` : last ? `${provider}: đang bật (provider cuối, không tắt được)` : `${provider}: đang bật · bấm để tắt`}
            onPress={() => save.mutate(off ? disabled.filter((entry) => entry !== provider) : [...disabled, provider])}
          />
        );
      })}
      {save.error ? <Notice theme={theme} tone="danger">{errorText(save.error)}</Notice> : null}
    </View>
  );
}

type EditorProps = {
  theme: Theme;
  layout: Layout;
  initial: Draft;
  // undefined khi đang tạo mới.
  saved?: AgentDetail;
  onSaved: (id: string) => void;
  onDeleted: (stillExists: boolean) => void;
  onDuplicate: (draft: Draft) => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
};

function AgentEditor({ theme, layout, initial, saved, onSaved, onDeleted, onDuplicate, onCancel, onDirtyChange }: EditorProps) {
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState({} as Errors);
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const toast = useToast();
  const saveAgent = useRpc(saveAgentRpc);
  const deleteAgent = useRpc(deleteAgentRpc);
  const readOnly = saved !== undefined && saved.source !== "custom";
  const overridesBundled = saved?.source === "custom" && saved.layers.includes("bundled");
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const dirty = !readOnly && JSON.stringify(draft) !== JSON.stringify(initial);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const save = useMutation({
    mutationFn: async () => {
      const parsed = parseDraft(draft);
      if (!parsed.success) {
        const next: Errors = {};
        for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
        setErrors(next);
        throw new Error("Kiểm tra lại các trường được đánh dấu.");
      }
      setErrors({});
      return saveAgent({ agent: parsed.data, overwrite: saved !== undefined });
    },
    onSuccess: async (agent) => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      toast.show("Đã lưu agent.", { variant: "success" });
      // Dùng lại giá trị server đã chuẩn hoá để form không còn bị coi là chưa lưu.
      setDraft(toDraft(agent));
      onSaved(agent.id);
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteAgent({ id: draft.id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      setConfirming(false);
      toast.show(overridesBundled ? "Đã khôi phục bản mặc định." : "Đã xoá agent.", { variant: "success" });
      onDeleted(overridesBundled);
    },
  });

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: layout.compact ? 18 : 20, fontWeight: "700" }}>
          {saved ? saved.name : "Agent mới"}
        </Text>
        {saved ? <Badge theme={theme} label={sourceLabel(saved.source, saved.layers)} tone={readOnly ? undefined : "accent"} /> : null}
      </View>
      {readOnly ? (
        <Notice theme={theme}>
          {saved?.source === "repo"
            ? "Agent này nằm trong repo nên chỉ đọc. Nhân bản để tạo bản tuỳ chỉnh trên host."
            : "Agent mặc định chỉ đọc. Nhân bản và giữ nguyên ID để ghi đè, hoặc đổi ID để tạo agent mới."}
        </Notice>
      ) : null}
      <Field
        theme={theme} label="ID" value={draft.id} onChangeText={(id) => set({ id })} error={errors.id}
        readOnly={saved !== undefined} placeholder="vi-du-agent"
        hint={saved ? undefined : "Slug viết thường. Trùng ID với agent mặc định sẽ ghi đè agent đó."}
      />
      <Field theme={theme} label="Tên hiển thị" value={draft.name} onChangeText={(name) => set({ name })} error={errors.name} readOnly={readOnly} />
      <Field
        theme={theme} label="Ghi chú" value={draft.notes} onChangeText={(notes) => set({ notes })} error={errors.notes}
        readOnly={readOnly} multiline hint="Mô tả ngắn khi nào nên dùng agent này."
      />
      <Choice
        theme={theme} label="Mode" value={draft.mode} options={modeOptions} onChange={(mode) => set({ mode })} disabled={readOnly}
        hint="auto tương ứng auto-review trên Codex và auto trên Claude. bypass bỏ qua bước duyệt quyền."
      />
      {errors.mode ? <Notice theme={theme} tone="danger">{errors.mode}</Notice> : null}
      <Choice
        theme={theme} label="Provider mặc định" value={draft.provider}
        options={[{ value: "", label: "Không đặt" }, { value: "codex", label: "codex" }, { value: "claude", label: "claude" }]}
        onChange={(provider) => set({ provider })} disabled={readOnly}
      />
      {errors.provider ? <Notice theme={theme} tone="danger">{errors.provider}</Notice> : null}
      <Field
        theme={theme} label="Model mặc định" value={draft.model} onChangeText={(model) => set({ model })}
        error={errors.model} readOnly={readOnly} placeholder="Ví dụ claude/sonnet (tên dòng = bản mới nhất)"
      />
      <Field
        theme={theme} label="Effort mặc định" value={draft.effort} onChangeText={(effort) => set({ effort })}
        error={errors.effort} readOnly={readOnly} placeholder="Ví dụ medium"
      />
      <Field
        theme={theme} label="Công cụ được dùng" value={draft.tools} onChangeText={(tools) => set({ tools })}
        error={errors.tools} readOnly={readOnly} multiline placeholder={"Read\nGrep\nGlob"}
        hint="Mỗi dòng một tên công cụ. Để trống = mọi công cụ. Claude bị chặn thật các công cụ built-in ngoài danh sách (không đụng MCP); Codex chỉ nhận lời nhắc trong prompt nên không bị chặn cứng."
      />
      <Field
        theme={theme} label="Công cụ bị cấm" value={draft.disallowedTools} onChangeText={(disallowedTools) => set({ disallowedTools })}
        error={errors.disallowedTools} readOnly={readOnly} multiline placeholder={"Write\nEdit"} hint="Mỗi dòng một tên công cụ. Có thể để trống."
      />
      <Field
        theme={theme} label="System prompt" value={draft.systemPrompt} onChangeText={(systemPrompt) => set({ systemPrompt })}
        error={errors.systemPrompt} readOnly={readOnly} multiline code minHeight={layout.compact ? 260 : 340}
      />
      {save.error ? <Notice theme={theme} tone="danger">{errorText(save.error)}</Notice> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {readOnly ? (
          <Button theme={theme} label="Nhân bản" tone="primary" onPress={() => onDuplicate(draft)} />
        ) : (
          <Button theme={theme} label={save.isPending ? "Đang lưu…" : "Lưu"} tone="primary" disabled={save.isPending} onPress={() => save.mutate()} />
        )}
        {saved ? null : <Button theme={theme} label="Huỷ" onPress={onCancel} disabled={save.isPending} />}
        {saved?.source === "custom" ? (
          <Button
            theme={theme} tone="danger" label={overridesBundled ? "Khôi phục mặc định" : "Xoá"}
            onPress={() => { remove.reset(); setConfirming(true); }}
          />
        ) : null}
      </View>
      <ConfirmModal
        theme={theme} open={confirming} pending={remove.isPending}
        title={overridesBundled ? "Khôi phục mặc định?" : "Xoá agent?"}
        message={overridesBundled
          ? `Bản tuỳ chỉnh của "${draft.id}" sẽ bị xoá và agent mặc định được dùng lại.`
          : `Agent "${draft.id}" sẽ bị xoá khỏi host. Thao tác này không hoàn tác được.`}
        confirmLabel={overridesBundled ? "Khôi phục" : "Xoá"}
        error={remove.error ? errorText(remove.error) : undefined}
        onConfirm={() => remove.mutate()} onClose={() => setConfirming(false)}
      />
    </View>
  );
}

type BrokenProps = { theme: Theme; summary: AgentSummary; onDeleted: (stillExists: boolean) => void };

// Bản tuỳ chỉnh bị lỗi không mở được trong form. Cho phép xoá để quay về trạng thái dùng được.
function BrokenAgent({ theme, summary, onDeleted }: BrokenProps) {
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const deleteAgent = useRpc(deleteAgentRpc);
  const remove = useMutation({
    mutationFn: () => deleteAgent({ id: summary.id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      setConfirming(false);
      onDeleted(summary.layers.includes("bundled"));
    },
  });
  return (
    <View style={{ gap: 12 }}>
      <Notice theme={theme} tone="danger">{`Agent "${summary.id}" không hợp lệ. ${summary.error ?? ""}`}</Notice>
      {summary.source === "custom" ? (
        <Button theme={theme} tone="danger" label="Xoá bản tuỳ chỉnh" onPress={() => { remove.reset(); setConfirming(true); }} />
      ) : (
        <Notice theme={theme}>Sửa tệp AGENT.md trong repo để dùng agent này.</Notice>
      )}
      <ConfirmModal
        theme={theme} open={confirming} pending={remove.isPending} title="Xoá bản tuỳ chỉnh?"
        message={`Tệp tuỳ chỉnh của "${summary.id}" sẽ bị xoá khỏi host.`} confirmLabel="Xoá"
        error={remove.error ? errorText(remove.error) : undefined}
        onConfirm={() => remove.mutate()} onClose={() => setConfirming(false)}
      />
    </View>
  );
}

export function AgentSettings({ theme, layout }: PluginSurfaceProps) {
  const [workspaceId, setWorkspaceId] = useState("");
  const [selectedId, setSelectedId] = useState(null as string | null);
  const [creating, setCreating] = useState(null as Draft | null);
  const [dirty, setDirty] = useState(false);
  const scope = workspaceId ? { workspaceId } : {};
  const listAgents = useRpc(listAgentsRpc);
  const getAgent = useRpc(getAgentRpc);
  const list = useQuery({ queryKey: [...queryRoot, "list", workspaceId], queryFn: () => listAgents(scope) });
  const summary = list.data?.agents.find(({ id }) => id === selectedId);
  const detail = useQuery({
    queryKey: [...queryRoot, "detail", workspaceId, selectedId],
    queryFn: () => getAgent({ id: selectedId ?? "", ...scope }),
    enabled: selectedId !== null && creating === null && !summary?.error,
    // Mỗi lần chọn đều đọc bản mới và không tự tải lại khi người dùng đang sửa form.
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const afterDelete = (stillExists: boolean) => {
    if (!stillExists) setSelectedId(null);
  };

  let pane = null;
  if (creating) {
    pane = (
      <AgentEditor
        key={`new:${creating.id}`} theme={theme} layout={layout} initial={creating}
        onSaved={(id) => { setCreating(null); setSelectedId(id); }}
        onDeleted={afterDelete} onDuplicate={setCreating} onCancel={() => setCreating(null)} onDirtyChange={setDirty}
      />
    );
  } else if (summary?.error) {
    pane = <BrokenAgent theme={theme} summary={summary} onDeleted={afterDelete} />;
  } else if (detail.data) {
    pane = (
      <AgentEditor
        key={`${detail.data.id}:${detail.data.source}`}
        theme={theme} layout={layout} initial={toDraft(detail.data)} saved={detail.data}
        onSaved={setSelectedId} onDeleted={afterDelete} onCancel={() => setSelectedId(null)} onDirtyChange={setDirty}
        onDuplicate={(draft) => {
          // Bỏ chọn bản gốc để sau khi lưu, chi tiết được đọc lại từ host thay vì dùng bản đang hiển thị.
          setSelectedId(null);
          setCreating({ ...draft, id: detail.data.source === "repo" ? `${draft.id}-copy` : draft.id });
        }}
      />
    );
  } else if (detail.error) {
    pane = (
      <View style={{ gap: 8 }}>
        <Notice theme={theme} tone="danger">{`Không tải được agent. ${errorText(detail.error)}`}</Notice>
        <Button theme={theme} label="Thử lại" onPress={() => void detail.refetch()} />
      </View>
    );
  } else if (selectedId !== null) {
    pane = <Busy theme={theme} label="Đang tải agent…" />;
  }

  return (
    <LibraryShell
      theme={theme} layout={layout} title="Agents" createLabel="Tạo agent" emptyText="Chưa có agent nào."
      info="Agent chuyên trách dùng cho create_worker và workflow. Có thể đặt provider, model và effort mặc định cho agent. Bản tuỳ chỉnh được lưu trên host này."
      banner={<View style={{ gap: 12 }}><ProviderToggles theme={theme} /><LegacyProfilesBanner theme={theme} /></View>}
      workspaceId={workspaceId}
      onWorkspaceChange={(next) => { setWorkspaceId(next); setSelectedId(null); setCreating(null); }}
      items={list.data?.agents.map((agent) => ({
        key: agent.id,
        title: agent.name,
        subtitle: agent.error ?? `${agent.id} · ${agent.notes}`,
        source: agent.source,
        layers: agent.layers,
        tag: agent.mode,
        error: agent.error,
      }))}
      loading={list.isPending} error={list.error ? errorText(list.error) : undefined} onRetry={() => void list.refetch()}
      selectedKey={creating ? null : selectedId}
      onSelect={(id) => { setCreating(null); setSelectedId(id); }}
      onCreate={() => { setSelectedId(null); setCreating(emptyDraft); }}
      detailOpen={creating !== null || selectedId !== null} dirty={dirty}
      onBack={() => { setCreating(null); setSelectedId(null); }}
    >
      {pane}
    </LibraryShell>
  );
}
