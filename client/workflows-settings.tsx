import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  deleteWorkflowRpc, getWorkflowRpc, listAgentsRpc, listWorkflowsRpc, saveWorkflowRpc, workflowDraft,
  type TeamMember, type WorkflowDetail, type WorkflowKind, type WorkflowSummary,
} from "../shared/library";
import {
  Badge, Busy, Button, Choice, ConfirmModal, errorText, Field, LibraryShell, Notice, sourceLabel,
  type Layout, type Theme,
} from "./library-ui";

type Draft = { kind: WorkflowKind; id: string; description: string; agent: string; team: TeamMember[]; content: string };
type Errors = { [field: string]: string | undefined };
type Selection = { kind: WorkflowKind; id: string };

const queryRoot = ["utracode", "workflows"];
const kindLabels = { guide: "Hướng dẫn", script: "Script" };
const kindOptions = [
  { value: "guide", label: "Hướng dẫn (.md)" },
  { value: "script", label: "Script (.workflow.js)" },
];
const guideTemplate = "# Tên workflow\n\n## Các bước\n\n1. Chốt yêu cầu và phạm vi từ handoff.\n2. Thực hiện và kiểm chứng.\n\n## Kết luận và bàn giao\n\nNêu kết quả và bằng chứng kiểm chứng.\n";
const scriptTemplate = [
  "export const meta = {",
  '  name: "Tên workflow",',
  '  description: "Mô tả ngắn về việc script làm.",',
  '  phases: [{ title: "Thực hiện" }],',
  "};",
  "",
  'phase("Thực hiện");',
  "const result = await agent(args?.task ?? \"Mô tả việc cần làm\", {",
  "  // model: tên dòng = bản mới nhất trên host; ID đầy đủ chỉ khi người dùng chỉ định phiên bản.",
  '  provider: "claude", model: "sonnet", effort: "medium",',
  "});",
  "return result;",
  "",
].join("\n");
const templates = { guide: guideTemplate, script: scriptTemplate };
const emptyDraft: Draft = { kind: "guide", id: "", description: "", agent: "implementer", team: [], content: guideTemplate };

const itemKey = ({ kind, id }: Selection) => `${kind}:${id}`;

function toDraft({ kind, id, description, agent, team, content }: WorkflowDetail): Draft {
  return { kind, id, description, agent: agent ?? "", team, content };
}

function parseDraft({ kind, id, description, agent, team, content }: Draft) {
  return workflowDraft.safeParse(kind === "guide" ? { kind, id, description, agent, team, content } : { kind, id, content });
}

type TeamProps = {
  theme: Theme;
  team: TeamMember[];
  agentOptions: { label: string; value: string }[];
  readOnly: boolean;
  error?: string;
  onChange: (team: TeamMember[]) => void;
};

function TeamEditor({ theme, team, agentOptions, readOnly, error, onChange }: TeamProps) {
  const update = (index: number, patch: Partial<TeamMember>) =>
    onChange(team.map((member, position) => (position === index ? { ...member, ...patch } : member)));
  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>Team</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
        Member mà agent lead có thể gọi qua create_worker. Có thể để trống.
      </Text>
      {team.map((member, index) => (
        <View key={index} style={{ gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border }}>
          <SettingsCard>
            <SettingsSelect
              label={`Member ${index + 1}`} value={member.agent} disabled={readOnly}
              options={withOption(agentOptions, member.agent)} onValueChange={(agent) => update(index, { agent })}
            />
          </SettingsCard>
          <Field theme={theme} label={`Vai trò của member ${index + 1}`} value={member.role} readOnly={readOnly} onChangeText={(role) => update(index, { role })} />
          <Field
            theme={theme} label={`Gọi member ${index + 1} khi`} value={member.when} readOnly={readOnly}
            onChangeText={(when) => update(index, { when })} placeholder="bản triển khai đã sẵn sàng để review"
          />
          {readOnly ? null : (
            <Button
              theme={theme} tone="danger" label="Bỏ member" accessibilityLabel={`Bỏ member ${index + 1}`}
              onPress={() => onChange(team.filter((_, position) => position !== index))}
            />
          )}
        </View>
      ))}
      {error ? <Notice theme={theme} tone="danger">{error}</Notice> : null}
      {readOnly ? null : (
        <Button
          theme={theme} label="Thêm member"
          onPress={() => onChange([...team, { agent: agentOptions[0]?.value ?? "", role: "", when: "" }])}
        />
      )}
    </View>
  );
}

// Giữ giá trị đang lưu trong danh sách chọn, kể cả khi agent đó không còn trên host.
function withOption(options: { label: string; value: string }[], value: string) {
  return !value || options.some((option) => option.value === value) ? options : [...options, { label: value, value }];
}

type EditorProps = {
  theme: Theme;
  layout: Layout;
  initial: Draft;
  // undefined khi đang tạo mới.
  saved?: WorkflowDetail;
  agentOptions: { label: string; value: string }[];
  onSaved: (selection: Selection) => void;
  onDeleted: (stillExists: boolean) => void;
  onDuplicate: (draft: Draft) => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
};

function WorkflowEditor(props: EditorProps) {
  const { theme, layout, initial, saved, agentOptions, onSaved, onDeleted, onDuplicate, onCancel, onDirtyChange } = props;
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState({} as Errors);
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const toast = useToast();
  const saveWorkflow = useRpc(saveWorkflowRpc);
  const deleteWorkflow = useRpc(deleteWorkflowRpc);
  const readOnly = saved !== undefined && saved.source !== "custom";
  const overridesBundled = saved?.source === "custom" && saved.layers.includes("bundled");
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const reference = `utracode:${draft.id || "ID"}`;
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
      return saveWorkflow({ workflow: parsed.data, overwrite: saved !== undefined });
    },
    onSuccess: async (workflow) => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      toast.show("Đã lưu workflow.", { variant: "success" });
      // Dùng lại giá trị server đã chuẩn hoá để form không còn bị coi là chưa lưu.
      setDraft(toDraft(workflow));
      onSaved({ kind: workflow.kind, id: workflow.id });
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteWorkflow({ kind: draft.kind, id: draft.id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      setConfirming(false);
      toast.show(overridesBundled ? "Đã khôi phục bản mặc định." : "Đã xoá workflow.", { variant: "success" });
      onDeleted(overridesBundled);
    },
  });

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: layout.compact ? 18 : 20, fontWeight: "700" }}>
          {saved ? (saved.name ?? saved.id) : "Workflow mới"}
        </Text>
        {saved ? <Badge theme={theme} label={sourceLabel(saved.source, saved.layers)} tone={readOnly ? undefined : "accent"} /> : null}
        {saved ? <Badge theme={theme} label={kindLabels[saved.kind]} /> : null}
      </View>
      {readOnly ? (
        <Notice theme={theme}>
          {saved?.source === "repo"
            ? "Workflow này nằm trong repo nên chỉ đọc. Nhân bản để tạo bản tuỳ chỉnh trên host."
            : "Workflow mặc định chỉ đọc. Nhân bản và giữ nguyên ID để ghi đè, hoặc đổi ID để tạo workflow mới."}
        </Notice>
      ) : null}
      <Choice
        theme={theme} label="Loại" value={draft.kind} options={kindOptions} disabled={saved !== undefined}
        onChange={(value) => {
          const kind: WorkflowKind = value === "script" ? "script" : "guide";
          // Chỉ đổi nội dung mẫu khi người dùng chưa sửa nội dung.
          set({ kind, content: draft.content === templates[draft.kind] ? templates[kind] : draft.content });
        }}
        hint="Hướng dẫn là tệp Markdown giao cho Worker. Script điều phối nhiều agent qua run_workflow."
      />
      <Field
        theme={theme} label="ID" value={draft.id} onChangeText={(id) => set({ id })} error={errors.id}
        readOnly={saved !== undefined} placeholder="vi-du-workflow"
        hint={saved ? `Tham chiếu: ${reference}` : `Slug viết thường. Sau khi lưu, dùng tham chiếu ${reference}. Trùng ID với workflow mặc định sẽ ghi đè workflow đó.`}
      />
      {draft.kind === "guide" ? (
        <>
          <Field
            theme={theme} label="Mô tả" value={draft.description} onChangeText={(description) => set({ description })}
            error={errors.description} readOnly={readOnly} multiline hint="Một câu nêu khi nào dùng workflow này."
          />
          <SettingsCard>
            <SettingsSelect
              label="Agent lead" hint="Agent nhận handoff và điều phối team." value={draft.agent} disabled={readOnly}
              options={withOption(agentOptions, draft.agent)} onValueChange={(agent) => set({ agent })} error={errors.agent}
            />
          </SettingsCard>
          <TeamEditor
            theme={theme} team={draft.team} agentOptions={agentOptions} readOnly={readOnly}
            error={errors.team} onChange={(team) => set({ team })}
          />
        </>
      ) : saved ? (
        <Notice theme={theme}>{`Mô tả lấy từ meta của script: ${saved.description}`}</Notice>
      ) : (
        <Notice theme={theme}>Tên và mô tả của script được đọc từ export const meta ở đầu tệp.</Notice>
      )}
      <Field
        theme={theme} label={draft.kind === "guide" ? "Nội dung Markdown" : "Mã nguồn script"} value={draft.content}
        onChangeText={(content) => set({ content })} error={errors.content} readOnly={readOnly}
        multiline code minHeight={layout.compact ? 280 : 360}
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
        title={overridesBundled ? "Khôi phục mặc định?" : "Xoá workflow?"}
        message={overridesBundled
          ? `Bản tuỳ chỉnh của "${draft.id}" sẽ bị xoá và workflow mặc định được dùng lại.`
          : `Workflow "${draft.id}" sẽ bị xoá khỏi host. Thao tác này không hoàn tác được.`}
        confirmLabel={overridesBundled ? "Khôi phục" : "Xoá"}
        error={remove.error ? errorText(remove.error) : undefined}
        onConfirm={() => remove.mutate()} onClose={() => setConfirming(false)}
      />
    </View>
  );
}

type BrokenProps = { theme: Theme; summary: WorkflowSummary; onDeleted: (stillExists: boolean) => void };

// Bản tuỳ chỉnh bị lỗi không mở được trong form. Cho phép xoá để quay về trạng thái dùng được.
function BrokenWorkflow({ theme, summary, onDeleted }: BrokenProps) {
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const deleteWorkflow = useRpc(deleteWorkflowRpc);
  const remove = useMutation({
    mutationFn: () => deleteWorkflow({ kind: summary.kind, id: summary.id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryRoot });
      setConfirming(false);
      onDeleted(summary.layers.includes("bundled"));
    },
  });
  return (
    <View style={{ gap: 12 }}>
      <Notice theme={theme} tone="danger">{`Workflow "${summary.id}" không hợp lệ. ${summary.error ?? ""}`}</Notice>
      {summary.source === "custom" ? (
        <Button theme={theme} tone="danger" label="Xoá bản tuỳ chỉnh" onPress={() => { remove.reset(); setConfirming(true); }} />
      ) : (
        <Notice theme={theme}>Sửa tệp workflow trong repo để dùng workflow này.</Notice>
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

export function WorkflowSettings({ theme, layout }: PluginSurfaceProps) {
  const [workspaceId, setWorkspaceId] = useState("");
  const [selected, setSelected] = useState(null as Selection | null);
  const [creating, setCreating] = useState(null as Draft | null);
  const [dirty, setDirty] = useState(false);
  const scope = workspaceId ? { workspaceId } : {};
  const listWorkflows = useRpc(listWorkflowsRpc);
  const getWorkflow = useRpc(getWorkflowRpc);
  const listAgents = useRpc(listAgentsRpc);
  const list = useQuery({ queryKey: [...queryRoot, "list", workspaceId], queryFn: () => listWorkflows(scope) });
  // Workflow tuỳ chỉnh dùng chung cho host nên chỉ chọn agent có trên host.
  const agents = useQuery({ queryKey: ["utracode", "agents", "list", ""], queryFn: () => listAgents({}) });
  const agentOptions = [
    ...(agents.data?.agents ?? []).filter((agent) => !agent.error).map(({ id, name }) => ({ label: `${name} (${id})`, value: id })),
    { label: "Worker động (worker)", value: "worker" },
  ];
  const selectedKey = selected ? itemKey(selected) : null;
  const summary = list.data?.workflows.find((workflow) => itemKey(workflow) === selectedKey);
  const detail = useQuery({
    queryKey: [...queryRoot, "detail", workspaceId, selectedKey],
    queryFn: () => getWorkflow({ kind: selected?.kind ?? "guide", id: selected?.id ?? "", ...scope }),
    enabled: selected !== null && creating === null && !summary?.error,
    // Mỗi lần chọn đều đọc bản mới và không tự tải lại khi người dùng đang sửa form.
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const afterDelete = (stillExists: boolean) => {
    if (!stillExists) setSelected(null);
  };

  let pane = null;
  if (creating) {
    pane = (
      <WorkflowEditor
        key={`new:${creating.kind}:${creating.id}`} theme={theme} layout={layout} initial={creating} agentOptions={agentOptions}
        onSaved={(selection) => { setCreating(null); setSelected(selection); }}
        onDeleted={afterDelete} onDuplicate={setCreating} onCancel={() => setCreating(null)} onDirtyChange={setDirty}
      />
    );
  } else if (summary?.error) {
    pane = <BrokenWorkflow theme={theme} summary={summary} onDeleted={afterDelete} />;
  } else if (detail.data) {
    pane = (
      <WorkflowEditor
        key={`${itemKey(detail.data)}:${detail.data.source}`}
        theme={theme} layout={layout} initial={toDraft(detail.data)} saved={detail.data} agentOptions={agentOptions}
        onSaved={setSelected} onDeleted={afterDelete} onCancel={() => setSelected(null)} onDirtyChange={setDirty}
        onDuplicate={(draft) => {
          // Bỏ chọn bản gốc để sau khi lưu, chi tiết được đọc lại từ host thay vì dùng bản đang hiển thị.
          setSelected(null);
          setCreating({ ...draft, id: detail.data.source === "repo" ? `${draft.id}-copy` : draft.id });
        }}
      />
    );
  } else if (detail.error) {
    pane = (
      <View style={{ gap: 8 }}>
        <Notice theme={theme} tone="danger">{`Không tải được workflow. ${errorText(detail.error)}`}</Notice>
        <Button theme={theme} label="Thử lại" onPress={() => void detail.refetch()} />
      </View>
    );
  } else if (selected !== null) {
    pane = <Busy theme={theme} label="Đang tải workflow…" />;
  }

  return (
    <LibraryShell
      theme={theme} layout={layout} title="Workflows" createLabel="Tạo workflow" emptyText="Chưa có workflow nào."
      info="Workflow hướng dẫn dùng với create_worker, workflow script dùng với run_workflow. Bản tuỳ chỉnh được lưu trên host này."
      workspaceId={workspaceId}
      onWorkspaceChange={(next) => { setWorkspaceId(next); setSelected(null); setCreating(null); }}
      items={list.data?.workflows.map((workflow) => ({
        key: itemKey(workflow),
        title: workflow.name ?? workflow.id,
        subtitle: workflow.error ?? `${workflow.id} · ${workflow.description}`,
        source: workflow.source,
        layers: workflow.layers,
        tag: kindLabels[workflow.kind],
        error: workflow.error,
      }))}
      loading={list.isPending} error={list.error ? errorText(list.error) : undefined} onRetry={() => void list.refetch()}
      selectedKey={creating ? null : selectedKey}
      onSelect={(key) => {
        const workflow = list.data?.workflows.find((entry) => itemKey(entry) === key);
        setCreating(null);
        if (workflow) setSelected({ kind: workflow.kind, id: workflow.id });
      }}
      onCreate={() => { setSelected(null); setCreating(emptyDraft); }}
      detailOpen={creating !== null || selected !== null} dirty={dirty}
      onBack={() => { setCreating(null); setSelected(null); }}
    >
      {pane}
    </LibraryShell>
  );
}
