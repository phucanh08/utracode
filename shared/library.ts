import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Hợp đồng dùng chung giữa client và server cho workflow và agent tuỳ chỉnh.
export const librarySlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const maxIdLength = 64;
export const maxContentLength = 128 * 1024;
export const reservedAgentIds = ["worker", "references"];

const line = (max: number) => z.string().trim()
  .min(1, "Không được để trống.")
  .max(max, `Tối đa ${max} ký tự.`);
const content = z.string()
  .max(maxContentLength, `Tối đa ${maxContentLength / 1024} KiB.`)
  .refine((value) => value.trim().length > 0, "Không được để trống.");

export const libraryId = z.string()
  .max(maxIdLength, `Tối đa ${maxIdLength} ký tự.`)
  .regex(librarySlug, "Phải là slug viết thường, ví dụ code-review.");
export const librarySource = z.enum(["bundled", "custom", "repo"]);
export const agentMode = z.enum(["default", "auto", "bypass"], "Mode phải là default, auto hoặc bypass.");
export const agentModelDefaults = {
  provider: z.enum(["codex", "claude"]).optional(),
  model: line(200).optional(),
  effort: line(120).optional(),
};
export type AgentModelDefaults = z.output<z.ZodObject<typeof agentModelDefaults>>;
export function modelSelection(model?: string) {
  const qualified = model?.match(/^(codex|claude)\/(.+)$/);
  return qualified ? { provider: qualified[1], model: qualified[2] } : { model };
}

export function modelProviderConflict({ provider, model }: { provider?: string; model?: string }) {
  const qualifiedProvider = modelSelection(model).provider;
  if (provider && qualifiedProvider && provider !== qualifiedProvider) {
    return `Provider "${provider}" mâu thuẫn với tiền tố "${qualifiedProvider}" của model "${model}".`;
  }
}

export function validateModelProvider(selection: AgentModelDefaults, ctx: z.RefinementCtx) {
  const message = modelProviderConflict(selection);
  if (message) ctx.addIssue({ code: "custom", path: ["model"], message });
}

export const workflowKind = z.enum(["guide", "script"]);

// source là lớp đang có hiệu lực. layers liệt kê mọi lớp có cùng ID.
const origin = { source: librarySource, layers: z.array(librarySource) };
const scope = { workspaceId: z.string().min(1).optional() };

export const agentDefinition = z.object({
  id: libraryId,
  name: line(120),
  notes: line(2000),
  mode: agentMode,
  ...agentModelDefaults,
  tools: z.array(line(120)).max(50, "Tối đa 50 công cụ.").default([]),
  disallowedTools: z.array(line(120)).max(50, "Tối đa 50 công cụ."),
  systemPrompt: content,
}).superRefine(validateModelProvider);
const agentProfile = z.object({
  id: z.string(),
  name: z.string(),
  notes: z.string(),
  mode: agentMode,
  ...agentModelDefaults,
  tools: z.array(z.string()).default([]),
  disallowedTools: z.array(z.string()),
  systemPrompt: z.string(),
});
const agentDetail = agentProfile.extend(origin);
const agentSummary = z.object({
  id: z.string(),
  name: z.string(),
  notes: z.string(),
  mode: agentMode.optional(),
  ...origin,
  error: z.string().optional(),
});

export const teamMember = z.object({ agent: line(maxIdLength), role: line(300), when: line(300) });
const guideDraft = z.object({
  kind: z.literal("guide"),
  id: libraryId,
  description: line(2000),
  agent: line(maxIdLength),
  team: z.array(teamMember).max(20, "Tối đa 20 member."),
  content,
});
const scriptDraft = z.object({ kind: z.literal("script"), id: libraryId, content });
export const workflowDraft = z.discriminatedUnion("kind", [guideDraft, scriptDraft]);

const savedTeam = z.array(z.object({ agent: z.string(), role: z.string(), when: z.string() }));
const workflowSummary = z.object({
  id: z.string(),
  kind: workflowKind,
  description: z.string(),
  name: z.string().optional(),
  agent: z.string().optional(),
  ...origin,
  error: z.string().optional(),
});
const workflowDetail = z.object({
  id: z.string(),
  kind: workflowKind,
  description: z.string(),
  name: z.string().optional(),
  agent: z.string().optional(),
  team: savedTeam,
  content: z.string(),
  ...origin,
});

export type LibrarySource = z.output<typeof librarySource>;
export type AgentMode = z.output<typeof agentMode>;
export type AgentDefinition = z.output<typeof agentDefinition>;
export type AgentDetail = z.output<typeof agentDetail>;
export type AgentSummary = z.output<typeof agentSummary>;
export type TeamMember = z.output<typeof teamMember>;
export type WorkflowKind = z.output<typeof workflowKind>;
export type WorkflowDraft = z.output<typeof workflowDraft>;
export type WorkflowDetail = z.output<typeof workflowDetail>;
export type WorkflowSummary = z.output<typeof workflowSummary>;

export const listAgentsRpc = defineRpc({
  name: "agents.list",
  input: z.object(scope),
  output: z.object({ agents: z.array(agentSummary) }),
});
export const getAgentRpc = defineRpc({
  name: "agents.get",
  input: z.object({ id: libraryId, ...scope }),
  output: agentDetail,
});
export const saveAgentRpc = defineRpc({
  name: "agents.save",
  input: z.object({ agent: agentDefinition, overwrite: z.boolean() }),
  output: agentDetail,
});
export const deleteAgentRpc = defineRpc({
  name: "agents.delete",
  input: z.object({ id: libraryId }),
  output: z.object({ deleted: z.boolean() }),
});
// Định nghĩa đang có hiệu lực trên host, dùng để nhận diện profile cũ do plugin cài.
export const agentDefinitionsRpc = defineRpc({
  name: "agents.definitions",
  input: z.object({}),
  output: z.object({ definitions: z.array(agentProfile) }),
});

export const listWorkflowsRpc = defineRpc({
  name: "workflows.list",
  input: z.object(scope),
  output: z.object({ workflows: z.array(workflowSummary) }),
});
export const getWorkflowRpc = defineRpc({
  name: "workflows.get",
  input: z.object({ kind: workflowKind, id: libraryId, ...scope }),
  output: workflowDetail,
});
export const saveWorkflowRpc = defineRpc({
  name: "workflows.save",
  input: z.object({ workflow: workflowDraft, overwrite: z.boolean() }),
  output: workflowDetail,
});
export const deleteWorkflowRpc = defineRpc({
  name: "workflows.delete",
  input: z.object({ kind: workflowKind, id: libraryId }),
  output: z.object({ deleted: z.boolean() }),
});

// Provider tạm tắt (D9): lưu trên host, không sửa code khi bật/tắt. Luôn phải còn ít nhất một provider.
export const knownProviders = ["codex", "claude"] as const;
export const disabledProviders = z.array(z.enum(knownProviders)).max(knownProviders.length)
  .refine((list) => new Set(list).size === list.length, "Provider bị lặp.")
  .refine((list) => list.length < knownProviders.length, "Phải còn ít nhất một provider được bật.");
export const providerSettingsRpc = defineRpc({
  name: "providers.get",
  input: z.object({}),
  output: z.object({ disabledProviders: z.array(z.string()) }),
});
export const saveProviderSettingsRpc = defineRpc({
  name: "providers.save",
  input: z.object({ disabledProviders }),
  output: z.object({ disabledProviders: z.array(z.string()) }),
});
