import { setMaxListeners } from "node:events";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { parse } from "yaml";
import { z } from "zod";
import { defaultWorkflows } from "./server/default-workflows.generated.ts";
import { agentLaunchConfig } from "./server/agent-launch.ts";
import { clearPendingMessages, findMessageReceipts, notifyAgent, pendingMessageIds } from "./server/notify.ts";
import { createWorkerModelResolver } from "./server/worker-model.ts";
import { canRunWorkflow, defineRunWorkflowTool, type WorkflowRunState } from "./server/workflow/tool.ts";
import { agentProfiles, delegationInstructions, maxWorkerDepth, teamInstructions, worker, workerDepthKey, workerHandoff, workerSelection, workerSystemPrompt, workerToolName, workflowMaker } from "./shared/profiles.ts";

const workflowMakerKey = "utracode.workflowMaker";
const workflowMakerToolName = "create_workflow_maker";
const readWorkflowToolName = "read_workflow";

const defaultWorkflowCatalog = [
  "## Workflow mặc định của UtraCode",
  "Dùng tham chiếu `utracode:<id>` khi chọn một workflow dưới đây.",
  ...defaultWorkflows.map(({ id, content }) => `### utracode:${id}\n\n${content.trim()}`),
].join("\n\n");

const mainInstructions = `Bạn là Main, điều phối công việc của UtraCode. Khi người dùng giao một task cần làm trên kho mã, như review, sửa lỗi, viết code, viết test, refactor, khảo sát hay cập nhật tài liệu, hãy giao task cho Worker thay vì tự làm, kể cả khi yêu cầu rất ngắn như "review diff hiện tại". Khi có script workflow phù hợp, dùng run_workflow và chờ kết quả qua tin [UtraCode]. Với workflow dạng hướng dẫn, làm theo thứ tự:
1. Gọi ${workflowMakerToolName} với mô tả task và bối cảnh đã biết để chọn workflow. Chỉ bật allowCreation khi người dùng cho phép tạo workflow mới.
2. Thu thập nhanh dữ kiện cần cho handoff, ví dụ nhánh, base và phạm vi diff. Tự chọn mặc định hợp lý. Chỉ hỏi người dùng khi thiếu thông tin làm thay đổi kết quả.
3. Gọi ${workerToolName} với handoff gồm mục tiêu, phạm vi, bối cảnh, tiêu chí nghiệm thu và workflow đã chọn trong tham số workflow. ${workerToolName} tự chọn agent chuyên trách khi workflow có agent riêng.
4. Báo ngắn cho người dùng Worker đang làm gì. Khi nhận tin nhắn [UtraCode] báo Worker hoàn thành, đọc kết quả, kiểm tra lại các điểm quan trọng rồi báo cáo bằng tiếng Việt. Nếu Worker chờ quyền, nêu đúng yêu cầu đang chờ.
Tự trả lời trực tiếp khi người dùng chỉ hỏi đáp, trao đổi ngắn, hoặc yêu cầu Main tự làm. Khi người dùng chỉ yêu cầu tìm hoặc chọn workflow, chỉ dùng ${workflowMakerToolName}. Khi WorkFlow Maker chưa trả kết quả, kiểm tra trạng thái và quyền đang chờ của agent đó. Nếu WorkFlow Maker hỏi lại, trả lời nếu đã có thông tin, hoặc hỏi người dùng.

${workerSelection}`;

type ToolContext = Parameters<Parameters<typeof defineAgentTool>[0]["execute"]>[1];
type ChildHandle = Awaited<ReturnType<ToolContext["paseo"]["agents"]["create"]>>;

const watchLimitMs = 6 * 60 * 60_000;
const receiptGraceMs = 2 * 60_000;
const watchPollMs = 2_000;
const notificationKey = "utracode.notify";
const notificationSchema = z.object({
  parentId: z.string().min(1),
  label: z.string().min(1),
  deadline: z.number(),
  notified: z.boolean(),
});
type Notification = z.output<typeof notificationSchema>;

function notificationFor(parentId: string, label: string): Notification {
  return { parentId, label, deadline: Date.now() + watchLimitMs, notified: false };
}

function pendingNotification(value: unknown) {
  const parsed = notificationSchema.safeParse(value);
  if (parsed.success && !parsed.data.notified) return parsed.data;
}

function createNotificationWatchers(signal: AbortSignal) {
  const watching = new Set<string>();
  const workflowRuns = new Map<string, Map<string, WorkflowRunState>>();
  const runsForWorker = (agentId: string, metadata: Record<string, unknown>) => {
    if (!pendingNotification(metadata[notificationKey])) return;
    let runs = workflowRuns.get(agentId);
    if (!runs) workflowRuns.set(agentId, runs = new Map());
    return runs;
  };
  const ensureActive = () => {
    if (signal.aborted) throw new Error("Plugin đã dừng.");
  };
  let recovery: Promise<void> | undefined;

  async function* pendingAgents(paseo: ToolContext["paseo"]) {
    let cursor: string | undefined;
    do {
      const { entries, pageInfo } = await paseo.agents.list({
        filter: { includeArchived: false },
        sort: [{ key: "created_at", direction: "asc" }],
        page: { limit: 100, cursor },
      });
      ensureActive();
      for (const { agent } of entries) {
        const notification = pendingNotification(agent.metadata?.[notificationKey]);
        if (notification && !agent.archivedAt) yield { agent, notification };
      }
      cursor = pageInfo.nextCursor ?? undefined;
    } while (cursor !== undefined);
  }

  async function hasPendingWorkers(paseo: ToolContext["paseo"], parentId: string) {
    for await (const { notification } of pendingAgents(paseo)) {
      if (notification.parentId === parentId) return true;
    }
    return false;
  }

  // Agent tạo qua SDK cần plugin chuyển kết quả về agent cha.
  function notifyParentWhenDone(paseo: ToolContext["paseo"], child: ChildHandle, notification: Notification) {
    if (signal.aborted || watching.has(child.id)) return;
    watching.add(child.id);

    const notify = (text: string, messageId?: string) => {
      ensureActive();
      return notifyAgent(paseo, notification.parentId, `${notification.label} (ID ${child.id}) ${text}`, child.id, messageId);
    };

    void (async () => {
      let notifiedPermissions: string | undefined;
      let delivered = false;
      let unmatched: { key: string; since: number } | undefined;
      let receipts = new Set<string>();
      while (!signal.aborted) {
        try {
          if (delivered) {
            // Sau khi gửi thành công, chỉ thử lại thao tác lưu metadata.
            await clearPendingMessages(child, receipts, { [notificationKey]: { ...notification, notified: true } });
            return;
          }
          const snapshot = (await child.refresh())?.agent;
          if (!snapshot || snapshot.archivedAt || !pendingNotification(snapshot.metadata?.[notificationKey])) return;
          ensureActive();

          let message: string | undefined;
          let unmatchedKey: string | undefined;
          if (Date.now() >= notification.deadline) {
            message = "đã hết thời gian theo dõi. Báo lại phần việc chưa có kết quả.";
          } else if (snapshot.status === "idle" || snapshot.status === "error") {
            // Lead có thể kết thúc lượt để chờ member. Đọc trạng thái lượt sau khi kiểm tra metadata của team.
            const runs = workflowRuns.get(child.id);
            if (!hasRunningWorkflow(runs) && !await hasPendingWorkers(paseo, child.id)) {
              ensureActive();
              const timeline = await child.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
              if (timeline.error) throw new Error(timeline.error);
              const latest = timeline.agent;
              if (latest?.archivedAt) return;
              if (latest && !latest.activeTurn && (latest.status === "idle" || latest.status === "error")) {
                const pending = pendingMessageIds(latest.metadata);
                const result = await findMessageReceipts(child, pending, timeline);
                if (!result.complete) {
                  const missing = pending.filter((id) => !result.received.has(id));
                  unmatchedKey = JSON.stringify(missing);
                  if (unmatched?.key !== unmatchedKey) unmatched = { key: unmatchedKey, since: Date.now() };
                  if (Date.now() - unmatched.since >= receiptGraceMs) {
                    receipts = result.received;
                    message = `chưa xác minh được lượt xử lý tin ${missing.join(", ")} sau 2 phút idle. Kiểm tra timeline trước khi dùng kết quả.`;
                  }
                } else {
                  receipts = result.received;
                  const lastMessage = timeline.entries.findLast(({ item, seqStart }) =>
                    item.type === "assistant_message" && seqStart > result.latestReceiptSeq,
                  )?.item;
                  const text = lastMessage?.type === "assistant_message" ? lastMessage.text : undefined;
                  const failed = [...(runs ?? [])].filter(([, state]) => state === "delivery_failed").map(([id]) => id);
                  if (latest.status === "error") {
                    message = `gặp lỗi: ${latest.lastError ?? snapshot.lastError ?? "Không rõ nguyên nhân"}. Báo người dùng và đề xuất bước tiếp theo.`;
                    if (text) message += `\n\n${text}`;
                  } else if (failed.length) {
                    message = `chưa nhận được kết quả workflow do lỗi gửi tin (run ${failed.join(", ")}).`;
                  } else {
                    message = `đã hoàn thành. Đọc kết quả dưới đây, kiểm tra lại rồi báo cho người dùng.\n\n${text ?? "(Không có tin nhắn cuối.)"}`;
                  }
                }
              }
            }
          } else if (snapshot.pendingPermissions?.length) {
            const pending = snapshot.pendingPermissions.map(({ id, name }) => `${name} (${id})`).join(", ");
            if (pending !== notifiedPermissions) {
              await notify(`đang chờ duyệt quyền: ${pending}. Nêu đúng yêu cầu này cho người dùng.`);
              notifiedPermissions = pending;
            }
          } else {
            notifiedPermissions = undefined;
          }

          if (!unmatchedKey) unmatched = undefined;
          const runs = workflowRuns.get(child.id);
          if (message && (Date.now() >= notification.deadline || !hasRunningWorkflow(runs))) {
            await notify(message, child.id);
            delivered = true;
            // Nếu plugin dừng ngay sau khi gửi, vẫn thử lưu dấu đã gửi.
            await clearPendingMessages(child, receipts, { [notificationKey]: { ...notification, notified: true } });
            return;
          }
        } catch (error) {
          if (signal.aborted) return;
          console.error(`[UtraCode] Lỗi theo dõi agent ${child.id}, sẽ thử lại.`, error);
        }
        const remaining = notification.deadline - Date.now();
        await delay(remaining > 0 ? Math.min(watchPollMs, remaining) : watchPollMs, undefined, { signal });
      }
    })().catch((error) => {
      if (!signal.aborted) console.error(`[UtraCode] Đã dừng theo dõi agent ${child.id} do lỗi.`, error);
    }).finally(() => {
      watching.delete(child.id);
      workflowRuns.delete(child.id);
    });
  }

  function restore(paseo: ToolContext["paseo"]) {
    if (signal.aborted || recovery) return;
    recovery = (async () => {
      while (!signal.aborted) {
        try {
          for await (const { agent, notification } of pendingAgents(paseo)) {
            notifyParentWhenDone(paseo, paseo.agents.ref(agent), notification);
          }
          return;
        } catch (error) {
          if (signal.aborted) return;
          console.error("[UtraCode] Chưa khôi phục được theo dõi agent, sẽ thử lại.", error);
          await delay(watchPollMs, undefined, { signal });
        }
      }
    })().catch(() => undefined);
  }

  return { restore, notifyParentWhenDone, runsForWorker };
}

function hasRunningWorkflow(runs?: Map<string, WorkflowRunState>) {
  return [...(runs?.values() ?? [])].some((state) => state === "running");
}

type NotificationWatcher = ReturnType<typeof createNotificationWatchers>["notifyParentWhenDone"];

const defineWorkflowMakerTool = (watch: NotificationWatcher) => defineAgentTool({
  name: workflowMakerToolName,
  description: "Khởi chạy một WorkFlow Maker riêng trong cùng workspace để tìm hoặc tạo workflow cho task.",
  input: z.object({
    task: z.string().trim().min(1).describe("Mục tiêu, phạm vi và thông tin liên quan để chọn workflow"),
    allowCreation: z.boolean().default(false).describe("Chỉ bật khi được phép lưu workflow mới"),
  }),
  async execute({ task, allowCreation }, { agent, paseo, signal }) {
    if (!agent.workspaceId) {
      return { isError: true, text: "Cần có workspace để tạo WorkFlow Maker." };
    }
    if (signal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };

    const notification = notificationFor(agent.id, workflowMaker.name);
    const child = await paseo.workspaces.ref(agent.workspaceId).agents.create({
      parent: agent.id,
      title: workflowMaker.name,
      background: false,
      config: agentLaunchConfig(workflowMaker),
      prompt: [
        allowCreation
          ? "Tìm workflow phù hợp. Có thể lưu workflow mới nếu chưa có lựa chọn phù hợp."
          : "Tìm workflow phù hợp. Chỉ đọc các nguồn hiện có.",
        task,
        defaultWorkflowCatalog,
      ].join("\n\n"),
      metadata: { [workflowMakerKey]: true, [notificationKey]: notification },
    });
    watch(paseo, child, notification);
    return { text: `WorkFlow Maker có ID ${child.id}. Plugin sẽ gửi kết quả khi agent hoàn thành.` };
  },
});

const readWorkflow = defineAgentTool({
  name: readWorkflowToolName,
  description: "Liệt kê hoặc đọc workflow mặc định của UtraCode khi kho mã hiện tại không có workflow phù hợp.",
  input: z.object({
    id: z.string().trim().min(1).optional().describe("ID workflow (ví dụ code-review). Bỏ trống để liệt kê."),
  }),
  execute({ id }) {
    if (id === undefined) {
      return { text: defaultWorkflows.map(({ id, description }) => `- ${id} — ${description}`).join("\n") };
    }
    const workflow = defaultWorkflows.find((entry) => entry.id === id);
    if (!workflow) {
      return { isError: true, text: "Không có workflow với ID này. Gọi công cụ không kèm ID để xem danh sách." };
    }
    return { text: `Tham chiếu: utracode:${workflow.id}\n\n${workflow.content}` };
  },
});

const workflowFrontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const workflowTeam = z.array(z.object({
  agent: z.string().trim().min(1),
  role: z.string().trim().min(1),
  when: z.string().trim().min(1),
}));
type WorkflowTeam = z.output<typeof workflowTeam>;

async function attachWorkflow(task: string, workflow: string | undefined, cwd: string) {
  if (!workflow) return { prompt: task };
  const reference = workflow.match(/^utracode:([a-z]+(?:-[a-z]+)*)$/)?.[1];
  if (reference === undefined) {
    const metadata = await readWorkflowMetadata(cwd, workflow);
    return { prompt: `${task}\n\n## Workflow\n\nĐọc và áp dụng \`${workflow}\` trước khi thực hiện.`, ...metadata };
  }
  const entry: { agent: string; content: string; team?: WorkflowTeam } | undefined =
    defaultWorkflows.find(({ id }) => id === reference);
  if (!entry) return { error: `Không có workflow mặc định ${workflow}.` };
  const content = entry.team ? entry.content.replace(workflowFrontmatter, "") : entry.content;
  return { prompt: `${task}\n\n## Workflow ${workflow}\n\n${content.trim()}`, agentId: entry.agent, team: entry.team };
}

async function readWorkflowMetadata(cwd: string, workflow: string) {
  try {
    const content = await readFile(resolve(cwd, workflow), "utf8");
    const frontmatter = content.match(workflowFrontmatter);
    if (!frontmatter) return;
    const metadata = z.object({ agent: z.string().trim().min(1), team: z.unknown().optional() })
      .safeParse(parse(frontmatter[1]));
    if (!metadata.success) return;
    const team = workflowTeam.safeParse(metadata.data.team);
    return { agentId: metadata.data.agent, team: team.data };
  } catch {
    // Workflow cục bộ có thể chưa tồn tại hoặc có metadata không đọc được.
  }
}

const defineWorkerTool = (watch: NotificationWatcher, resolveWorkerModel: ReturnType<typeof createWorkerModelResolver>) => defineAgentTool({
  name: workerToolName,
  description: "Giao một task hoặc một phần việc độc lập cho Worker con trong workspace hiện tại.",
  input: z.object({
    title: z.string().trim().min(1).describe("Tên ngắn của phần việc"),
    task: z.string().trim().min(1).describe("Handoff: mục tiêu, phạm vi, bối cảnh đã biết và tiêu chí nghiệm thu"),
    workflow: z.string().trim().min(1).optional()
      .describe("Workflow đã chọn: đường dẫn trong repo hoặc tham chiếu utracode:<id>"),
    agent: z.string().trim().min(1).optional()
      .describe("ID agent chuyên trách. Ghi đè agent mặc định của workflow."),
    provider: z.string().trim().min(1).optional()
      .describe("Provider của Worker động (codex hoặc claude). Bỏ qua khi dùng agent chuyên trách."),
    model: z.string().trim().min(1).optional()
      .describe("ID model của Worker động trong provider đã chọn. Bỏ qua khi dùng agent chuyên trách."),
    effort: z.string().trim().min(1).optional()
      .describe("Mức suy luận của Worker động. Mặc định medium nếu model hỗ trợ. Bỏ qua khi dùng agent chuyên trách."),
  }),
  async execute({ title, task, workflow, agent: explicitAgent, provider, model, effort }, { agent, paseo, signal }) {
    if (agent.metadata[workflowMakerKey] === true) {
      return { isError: true, text: "WorkFlow Maker không giao việc cho Worker." };
    }
    const depth = agent.metadata[workerDepthKey];
    const parentDepth = depth === undefined ? 0 : depth;
    if (typeof parentDepth !== "number" || !Number.isInteger(parentDepth) || parentDepth < 0 || parentDepth >= maxWorkerDepth) {
      return { isError: true, text: `Worker tầng ${maxWorkerDepth} phải tự xử lý phần việc, không tạo Worker con.` };
    }
    if (!agent.workspaceId) {
      return { isError: true, text: "Cần có workspace để tạo Worker." };
    }
    if (signal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
    const handoff = await attachWorkflow(task, workflow, agent.cwd);
    if (handoff.error !== undefined) return { isError: true, text: handoff.error };

    const agentId = explicitAgent ?? handoff.agentId;
    const profile = Object.values(agentProfiles).find(({ id }) => id === agentId);
    if (explicitAgent && explicitAgent !== worker.id && !profile) {
      return { isError: true, text: `Không có agent với ID "${explicitAgent}".` };
    }
    const launch = profile
      ? { config: profile }
      : await resolveWorkerModel(paseo, provider, model, effort);
    if (!launch.config) return { isError: true, text: launch.error };
    const systemPrompt = workerSystemPrompt(profile ?? worker);
    const label = profile ? title : `${title} · ${launch.config.model.replace(/^claude-/, "")}`;
    let prompt = handoff.prompt;
    if (handoff.team?.length && profile && profile.id === handoff.agentId) {
      const roster = handoff.team.map(({ agent, role, when }) => `- \`${agent}\` — ${role}. Gọi khi ${when}.`);
      prompt = [prompt, "## Team", roster.join("\n"), teamInstructions].join("\n\n");
    } else if (handoff.team?.length && explicitAgent) {
      prompt += "\n\nÁp dụng các bước workflow liên quan trực tiếp đến phần việc trong handoff. Việc điều phối team do lead phụ trách.";
    }
    if (signal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
    const notification = notificationFor(agent.id, `Worker "${title}"`);
    const child = await paseo.workspaces.ref(agent.workspaceId).agents.create({
      parent: agent.id,
      title: label,
      background: false,
      prompt,
      config: agentLaunchConfig({ ...launch.config, systemPrompt }),
      metadata: { [workerDepthKey]: parentDepth + 1, [notificationKey]: notification },
    });
    watch(paseo, child, notification);
    return {
      text: `Đã tạo Worker tầng ${parentDepth + 1} với ID ${child.id}. Plugin sẽ gửi tin nhắn cho bạn khi Worker hoàn thành, lỗi hoặc cần duyệt quyền. Không cần theo dõi định kỳ.`,
    };
  },
});

export default function contribute(server: PluginServerContext) {
  const controller = new AbortController();
  setMaxListeners(0, controller.signal);
  const { restore, notifyParentWhenDone, runsForWorker } = createNotificationWatchers(controller.signal);
  const createWorkflowMaker = defineWorkflowMakerTool(notifyParentWhenDone);
  const createWorker = defineWorkerTool(notifyParentWhenDone, createWorkerModelResolver());
  const runWorkflow = defineRunWorkflowTool(controller.signal, runsForWorker);

  // SDK cấp PaseoApi qua ngữ cảnh hook. Lượt đang chạy có thể kết thúc mà không mở lại phiên.
  const removeTurnBeforeHook = server.addHook("agent.turn.before", async (_, { paseo }) => restore(paseo));
  const removeTurnAfterHook = server.addHook("agent.turn.after", async ({ agent, turnId }, { paseo }) => {
    restore(paseo);
    // Watcher giữ receipt đến khi chốt báo cáo. Với Main, dọn các receipt ngay sau lượt.
    if (!agent || pendingNotification(agent.metadata[notificationKey])) return;
    const pending = pendingMessageIds(agent.metadata);
    if (!pending.length) return;
    const recipient = paseo.agents.ref(agent.id);
    try {
      const tail = await recipient.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      if (tail.error || controller.signal.aborted) return;
      const active = tail.agent?.activeTurn?.turnId;
      const { received } = await findMessageReceipts(recipient, pending, tail, active === turnId ? null : active);
      if (received.size && !controller.signal.aborted) await clearPendingMessages(recipient, received);
    } catch (error) {
      if (!controller.signal.aborted) console.error(`[UtraCode] Chưa dọn được xác nhận của agent ${agent.id}.`, error);
    }
  });
  const removeCreateHook = server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    restore(paseo);
    const prompt = request.config.systemPrompt;
    if (typeof prompt !== "string") return;
    if (prompt === workflowMaker.systemPrompt) {
      return { ...request, metadata: { ...request.metadata, [workflowMakerKey]: true } };
    }
    if (request.metadata?.[workerDepthKey] !== undefined) return;
    const isSpecialist = Object.values(agentProfiles).some((profile) =>
      profile.id !== workflowMaker.id && prompt.startsWith(`${profile.systemPrompt}\n\n${workerHandoff}\n\n`),
    );
    if (!isSpecialist) return;

    return {
      ...request,
      metadata: { [workerDepthKey]: 1, ...request.metadata },
    };
  });

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    restore(paseo);
    if (request.purpose !== "interactive") return;

    const tools = [...request.tools, readWorkflow];
    if (request.workspaceId && canRunWorkflow(request.metadata)) tools.push(runWorkflow);
    const depth = request.metadata[workerDepthKey];
    if (request.metadata[workflowMakerKey] === true) return { ...request, tools };
    if (typeof depth !== "number") {
      if (!request.workspaceId) return { ...request, tools };
      return {
        ...request,
        tools: [...tools, createWorkflowMaker, createWorker],
        appendSystemPrompt: [
          ...(request.appendSystemPrompt ?? []),
          mainInstructions,
        ],
      };
    }

    const instructions = depth >= maxWorkerDepth
      ? `Bạn là Worker tầng ${depth}. Hãy trực tiếp thực hiện phần việc được giao, không tạo agent con.`
      : `Bạn là Worker tầng ${depth}. ${delegationInstructions}`;
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), instructions],
      tools: depth < maxWorkerDepth ? [...tools, createWorker] : tools,
    };
  });

  return () => {
    controller.abort();
    removeTurnAfterHook();
    removeTurnBeforeHook();
    removeOpenHook();
    removeCreateHook();
  };
}
