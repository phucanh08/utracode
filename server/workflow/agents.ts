import { setTimeout as delay } from "node:timers/promises";
import type { PaseoAgentHandle, PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import { agentProfiles, maxWorkerDepth, modeIds, worker, workerDepthKey } from "../../shared/profiles.ts";
import { agentLaunchConfig } from "../agent-launch.ts";
import { notifyAgent } from "../notify.ts";

export const workflowMetadataKey = "utracode.wf";
const maxConcurrentAgents = 4;
const maxAgents = 50;
const defaultAgentTimeoutMs = 10 * 60_000;
const maxAgentBodyBytes = 120 * 1024;

const requestSchema = z.object({
  op: z.literal("agent"),
  id: z.number().int().positive(),
  prompt: z.string().min(1),
  opts: z.strictObject({
    label: z.string().trim().min(1).max(120).optional(),
    phase: z.string().trim().min(1).max(120).optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    agentType: z.string().trim().min(1).optional(),
    model: z.string().regex(/^[^/\s]+\/[^\s]+$/).optional(),
    effort: z.string().trim().min(1).optional(),
    timeoutMs: z.number().int().positive().max(2_147_483_647).optional(),
  }),
});

type Request = z.output<typeof requestSchema>;
type Answer = string | object | null;

function configFor(opts: Request["opts"]) {
  // Giữ mặc định của script cũ dùng agentType: "worker".
  const profile = opts.agentType === worker.id
    ? {
      ...worker, provider: "codex", model: "gpt-6.2-sol",
      thinkingOptionId: "medium", modeId: modeIds.codex.auto, options: undefined,
    }
    : Object.values(agentProfiles).find(({ id }) => id === (opts.agentType ?? "explorer"));
  if (!profile) throw new Error(`Không có agent với ID "${opts.agentType}".`);

  const config = agentLaunchConfig(profile);
  if (!opts.model || opts.model.split("/", 1)[0] === profile.provider) {
    return { ...config, provider: opts.model ?? config.provider, thinkingOptionId: opts.effort ?? config.thinkingOptionId };
  }

  // Các tùy chọn và mode của profile chỉ áp dụng cho provider gốc.
  const provider = opts.model.split("/", 1)[0];
  const modeId = provider === "codex" ? agentProfiles.verifier.modeId : agentProfiles.explorer.modeId;
  const disallowed = config.options?.disallowedTools;
  const systemPrompt = Array.isArray(disallowed)
    ? `${config.systemPrompt}\n\nKhông dùng các công cụ tương đương với: ${disallowed.join(", ")}.`
    : config.systemPrompt;
  return {
    ...config,
    provider: opts.model,
    modeId,
    thinkingOptionId: opts.effort ?? config.thinkingOptionId,
    options: undefined,
    systemPrompt,
  };
}

type AgentPoolOptions = {
  paseo: PaseoApi;
  workspaceId: string;
  callerId: string;
  permissionParentId?: string | null;
  runId: string;
  deadline: number;
  maxTokens: number;
  signal: AbortSignal;
  log: (text: string) => void;
};

export function createAgentPool(options: AgentPoolOptions) {
  const { paseo, workspaceId, callerId, permissionParentId, runId, deadline, maxTokens, signal, log } = options;
  const permissionRecipients = new Set([callerId]);
  if (permissionParentId) permissionRecipients.add(permissionParentId);
  const queue: { request: Request; answer: (value: Answer) => void }[] = [];
  let active = 0;
  let attempted = 0;
  let created = 0;
  let spent = 0;

  const onStop = () => {
    for (const { answer } of queue.splice(0)) answer(null);
  };
  signal.addEventListener("abort", onStop, { once: true });

  function pump() {
    while (!signal.aborted && active < maxConcurrentAgents && queue.length) {
      const { request, answer } = queue.shift()!;
      if (spent >= maxTokens || attempted >= maxAgents) {
        log(spent >= maxTokens ? "Đã hết ngân sách token." : "Đã đạt giới hạn 50 agent mỗi run.");
        answer(null);
        continue;
      }
      ++active;
      ++attempted;
      void runAgent(request).then(answer).finally(() => {
        --active;
        pump();
      });
    }
  }

  function request(message: unknown): Promise<Answer> {
    if (signal.aborted) return Promise.resolve(null);
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) {
      log(`Đầu vào agent không hợp lệ. ${parsed.error.issues[0]?.message ?? ""}`);
      return Promise.resolve(null);
    }
    if (attempted + queue.length >= maxAgents) {
      log("Đã đạt giới hạn 50 agent mỗi run.");
      return Promise.resolve(null);
    }
    return new Promise((answer) => {
      queue.push({ request: parsed.data, answer });
      pump();
    });
  }

  async function runAgent({ id, prompt, opts }: Request): Promise<Answer> {
    const label = opts.label ?? `Agent ${id}`;
    const prefix = opts.phase ? `${opts.phase} / ${label}` : label;
    const expiresAt = Math.min(deadline, Date.now() + (opts.timeoutMs ?? defaultAgentTimeoutMs));
    let child: PaseoAgentHandle | undefined;
    let archiveTask: Promise<unknown> | undefined;
    const archive = () => {
      if (!child) return;
      const handle = child;
      archiveTask ??= Promise.resolve().then(() => handle.archive()).catch((error) => {
        log(`${prefix}: lỗi archive agent. ${String(error)}`);
      });
      return archiveTask;
    };

    try {
      const config = configFor(opts);
      const validator = opts.schema && z.fromJSONSchema(opts.schema);
      const schemaInstruction = opts.schema
        ? `Chỉ trả JSON đúng schema sau, không dùng Markdown hoặc thêm lời giải thích ngoài JSON.\n${JSON.stringify(opts.schema)}`
        : "";
      child = await paseo.workspaces.ref(workspaceId).agents.create({
        parent: callerId,
        background: true,
        title: label,
        prompt: schemaInstruction ? `${prompt}\n\n${schemaInstruction}` : prompt,
        config,
        outputSchema: config.provider.startsWith("codex/") ? opts.schema : undefined,
        metadata: {
          [workflowMetadataKey]: { runId, key: String(id) },
          [workerDepthKey]: maxWorkerDepth,
        },
      });
      ++created;
      signal.addEventListener("abort", archive, { once: true });
      if (signal.aborted) return null;

      let notifiedPermissions: string | undefined;
      const notifiedRecipients = new Set<string>();
      let retries = 0;
      while (!signal.aborted && Date.now() < expiresAt) {
        const turn = await child.waitForFinish(Math.max(1, expiresAt - Date.now()));
        if (signal.aborted) return null;
        const snapshot = (await child.refresh())?.agent;
        if (signal.aborted) return null;
        if (!snapshot || snapshot.archivedAt || snapshot.status === "closed") {
          log(`${prefix}: phiên agent đã đóng.`);
          return null;
        }
        if (turn.status === "permission") {
          const pending = snapshot.pendingPermissions?.map(({ id, name }) => `${name} (${id})`).join(", ");
          if (pending !== notifiedPermissions) {
            notifiedRecipients.clear();
            notifiedPermissions = pending;
          }
          if (pending) {
            const childId = child.id;
            const text = `Workflow (run ${runId}), agent "${label}" (ID ${childId}) đang chờ duyệt quyền: ${pending}. Nêu đúng yêu cầu này cho người dùng.`;
            await Promise.all([...permissionRecipients].map(async (recipient) => {
              if (notifiedRecipients.has(recipient)) return;
              try {
                await notifyAgent(paseo, recipient, text, childId);
                notifiedRecipients.add(recipient);
              } catch (error) {
                log(`${prefix}: lỗi gửi yêu cầu duyệt quyền. ${String(error)}`);
              }
            }));
          }
          const remaining = expiresAt - Date.now();
          if (remaining > 0) await delay(Math.min(1_000, remaining), undefined, { signal });
          continue;
        }

        if (turn.status !== "timeout") {
          const usage = turn.final?.lastUsage ?? snapshot.lastUsage ?? child.lastUsage;
          spent += (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
        }
        if (turn.status !== "idle") {
          log(`${prefix}: ${turn.status === "timeout" ? "hết thời gian" : (turn.error ?? "agent gặp lỗi")}.`);
          return null;
        }

        const text = turn.lastMessage;
        if (!validator) return fitAnswer(text, prefix, log);
        if (text) {
          const value = parseAnswer(text, validator);
          if (value !== null) return fitAnswer(value, prefix, log);
        }
        if (retries === 2 || spent >= maxTokens || Date.now() >= expiresAt) {
          log(`${prefix}: không nhận được JSON đúng schema sau ${retries} lần yêu cầu sửa.`);
          return null;
        }
        ++retries;
        await child.send(`Kết quả trước không khớp schema. Hãy sửa lại.\n${schemaInstruction}`);
      }
      if (!signal.aborted) log(`${prefix}: hết thời gian.`);
      return null;
    } catch (error) {
      if (!signal.aborted) log(`${prefix}: ${String(error)}`);
      return null;
    } finally {
      signal.removeEventListener("abort", archive);
      await archive();
    }
  }

  return {
    request,
    stats: () => ({ spent, created }),
  };
}

function parseAnswer(text: string, validator: z.ZodType): Answer {
  try {
    const value: unknown = JSON.parse(text);
    if ((typeof value === "string" || (typeof value === "object" && value !== null)) && validator.safeParse(value).success) {
      return value;
    }
  } catch {
    // JSON không hợp lệ được xử lý bằng lượt yêu cầu sửa.
  }
  return null;
}

function fitAnswer(value: Answer, label: string, log: AgentPoolOptions["log"]): Answer {
  if (value !== null && Buffer.byteLength(JSON.stringify(value)) > maxAgentBodyBytes) {
    log(`${label}: kết quả agent vượt giới hạn IPC.`);
    return null;
  }
  return value;
}
