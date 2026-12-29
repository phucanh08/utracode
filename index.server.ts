import { setMaxListeners } from "node:events";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginRpcContract } from "@getpaseo/plugin";
import { defineAgentTool, type PluginHandlerContext, type PluginServerContext, type PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { parse } from "yaml";
import { z } from "zod";
import { agentLaunchConfig } from "./server/agent-launch.ts";
import { buildForkContext } from "./server/fork-context.ts";
import { modelSelection, type AgentModelDefaults } from "./shared/library.ts";
import { createAutoResume } from "./server/auto-resume/index.ts";
import { registerAutoResumeRpc } from "./server/auto-resume/rpc.ts";
import { createLibrary, registerLibraryRpc, type Library } from "./server/library/index.ts";
import { createProjectMemory } from "./server/memory/index.ts";
import { registerMemoryRpc } from "./server/memory/rpc.ts";
import { botDir, botInstructions, botMemoryFraming, createBotIdentity, defineBotProfileTool, parentLabel, registerBotRpc } from "./server/bot/index.ts";
import { guideBody, type Guide } from "./server/library/workflows.ts";
import { clearPendingMessages, findMessageReceipts, notifyAgent, pendingMessageIds } from "./server/notify.ts";
import { createWorkerModelResolver, enabledProviders, isModelLimitError } from "./server/worker-model.ts";
import { markInterruptedRuns, pruneRuns } from "./server/workflow/run-store.ts";
import { canRunWorkflow, defineReadWorkflowResultTool, defineRunWorkflowTool, type WorkflowRunState } from "./server/workflow/tool.ts";
import { agentProfiles, maxWorkerDepth, noSubWorkersKey, workerTierInstructions, modeIds, readAgentReferenceToolName, teamInstructions, withToolRestrictions, worker, workerDepthKey, workerHandoff, workerSelection, workerSystemPrompt, withReferenceList, workerToolName, workflowMaker } from "./shared/profiles.ts";
import { legacySystemPrompts } from "./shared/legacy-prompts.ts";

const workflowMakerKey = "utracode.workflowMaker";
const workflowMakerToolName = "create_workflow_maker";
const readWorkflowToolName = "read_workflow";

// Gồm bản đi kèm plugin và bản tuỳ chỉnh đang có hiệu lực trên host.
function workflowCatalog(guides: Guide[]) {
  return [
    "## Workflow mặc định của UtraCode",
    "Dùng tham chiếu `utracode:<id>` khi chọn một workflow dưới đây.",
    ...guides.map(({ id, content }) => `### utracode:${id}\n\n${content.trim()}`),
  ].join("\n\n");
}

const mainInstructions = `Bạn là Main, điều phối công việc của UtraCode. Khi người dùng giao một task cần làm trên kho mã, như review, sửa lỗi, viết code, viết test, refactor, khảo sát hay cập nhật tài liệu, hãy giao task cho Worker thay vì tự làm. Việc nhỏ (một tệp, một lệnh, review diff ngắn) thì tự làm hoặc giao đúng một Worker không kèm workflow, không gọi ${workflowMakerToolName} hay clarify-task. Việc cần phản hồi liên tục với người dùng (UI/UX, cảm giác tương tác) thì làm cùng người dùng. Main tự sửa tệp cũng là writer. Khi có script workflow phù hợp, dùng run_workflow và chờ kết quả qua tin [UtraCode]. Với workflow dạng hướng dẫn, làm theo thứ tự:
1. Gọi ${workflowMakerToolName} với mô tả task và bối cảnh đã biết để chọn workflow. Chỉ bật allowCreation khi người dùng cho phép tạo workflow mới.
2. Thu thập nhanh dữ kiện cần cho handoff, ví dụ nhánh, base và phạm vi diff. Tự chọn mặc định hợp lý, coi đó là giả thuyết của Main và nêu ở báo cáo. Chỉ hỏi người dùng khi thiếu thông tin làm thay đổi kết quả.
3. Gọi ${workerToolName} với handoff gồm mục tiêu, phạm vi, bối cảnh, tiêu chí nghiệm thu và workflow đã chọn trong tham số workflow. ${workerToolName} dùng vai trò do workflow khai báo. Chỉ truyền provider, model và effort khi agent không có mặc định, hoặc khi người dùng yêu cầu model cụ thể.
4. Báo ngắn cho người dùng Worker đang làm gì. Khi nhận tin nhắn [UtraCode] báo Worker hoàn thành, đọc kết quả, kiểm tra lại các điểm quan trọng rồi báo cáo bằng tiếng Việt. Nếu Worker chờ quyền, nêu đúng yêu cầu đang chờ.
Brief khi gọi ${workerToolName} nêu: Objective, Premise (ràng buộc bắt buộc có nguồn, tách khỏi lựa chọn đang dùng), Owned scope, Excluded, Authority, Concurrency (read-only hoặc exclusive-writer), Verification (lệnh cụ thể) và Handoff contract. Worker được commit; chỉ cho push, deploy hay hành động ra ngoài khi ghi rõ trong brief. Câu hỏi cần có trước khi làm thì tự hỏi người dùng, đừng đẩy cho Worker. Cùng một checkout chỉ giao cho một writer tại một thời điểm.
Đề bài nêu sẵn cách làm (hàm, công cụ, kiến trúc) mà chưa nêu vấn đề hay outcome thì hỏi vấn đề trước khi giao. Yêu cầu thiếu outcome, proof hoặc scope thì không giao writer: tự đọc workflow clarify-task bằng read_workflow và hỏi người dùng trực tiếp (Main tự chạy, không giao Worker). Workflow brainstorm cũng vậy: Main tự hỏi phần mở đầu trước khi giao Worker.
Báo cáo người dùng sau khi giao Worker hoặc chạy workflow theo 5 mục, bỏ mục rỗng: (1) brief đã giao, một dòng; (2) ràng buộc từ người dùng, kèm nguồn; (3) mặc định Main tự chọn; (4) bất đồng, điểm chưa chắc, việc Defer chưa giải; (5) Unknown. Hỏi đáp và việc nhỏ chỉ trả 1–2 dòng.
Trước khi nhận kết quả writer, kiểm: SHA tồn tại (git cat-file -e), commit không có path ngoài phạm vi (git show --stat), verification có lệnh và output thật, không có hai writer trên cùng checkout.
Khi tin [UtraCode] báo cần quyết định: (a) kết quả script có status "needs_decision" kèm questions, hỏi người dùng rồi chạy lại run_workflow với cùng name hoặc scriptPath, resumeFromRunId là run đó và args gốc giữ nguyên, chỉ thêm args.decisions; (b) Worker kết thúc lượt bằng khối [CẦN QUYẾT ĐỊNH], hỏi người dùng các câu trong khối rồi chuyển câu trả lời bằng send_agent_prompt tới Worker đó. Không tự quyết thay người dùng.
Tự trả lời trực tiếp khi người dùng chỉ hỏi đáp, trao đổi ngắn, hoặc yêu cầu Main tự làm. Khi người dùng chỉ yêu cầu tìm hoặc chọn workflow, chỉ dùng ${workflowMakerToolName}. Khi WorkFlow Maker chưa trả kết quả, kiểm tra trạng thái và quyền đang chờ của agent đó. Nếu WorkFlow Maker hỏi lại, trả lời nếu đã có thông tin, hoặc hỏi người dùng.

${workerSelection}`;

// Một dòng ngắn khi có provider đang tạm tắt để Main và Worker không chọn nhầm.
function providerNotice(disabled: readonly string[]) {
  if (!disabled.length) return;
  const enabled = enabledProviders(disabled);
  return `Provider đang tạm tắt: ${disabled.join(", ")}. Chỉ dùng ${enabled.join(", ")}; không truyền provider hoặc model của provider tắt (sẽ báo lỗi), và để agent có mặc định tự chuyển provider.`;
}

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
  modelNotice: z.string().optional(),
  defaultSelection: z.object({
    provider: z.enum(["codex", "claude"]),
    model: z.string(),
    thinkingOptionId: z.string().optional(),
    mode: z.enum(["default", "auto", "bypass"]),
  }).optional(),
});
type Notification = z.output<typeof notificationSchema>;

function notificationFor(
  parentId: string, label: string, launch: Awaited<ReturnType<ReturnType<typeof createWorkerModelResolver>>>,
  mode: keyof typeof modeIds.codex = "auto",
): Notification {
  const selection = launch.usesDefaultModel && launch.config;
  return {
    parentId, label, deadline: Date.now() + watchLimitMs, notified: false,
    ...(launch.notice ? { modelNotice: launch.notice } : {}),
    ...(selection ? { defaultSelection: {
      provider: selection.provider, model: selection.model, thinkingOptionId: selection.thinkingOptionId, mode,
    } } : {}),
  };
}

function logModelNotice(notice?: string) {
  if (notice) console.info(`[UtraCode] ${notice}`);
  return notice ? `\n${notice}` : "";
}

function pendingNotification(value: unknown) {
  const parsed = notificationSchema.safeParse(value);
  if (parsed.success && !parsed.data.notified) return parsed.data;
}

function createNotificationWatchers(signal: AbortSignal, resolveWorkerModel: ReturnType<typeof createWorkerModelResolver>) {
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
                  const lastError = latest.lastError ?? snapshot.lastError;
                  const selection = notification.defaultSelection;
                  if (latest.status === "error" || (!text && selection && isModelLimitError(lastError))) {
                    message = `gặp lỗi: ${lastError ?? "Không rõ nguyên nhân"}. Báo người dùng và đề xuất bước tiếp theo.`;
                    if (selection && isModelLimitError(lastError)) {
                      const alternate = await resolveWorkerModel.suggestAlternative(paseo, selection, selection.mode);
                      if (alternate) {
                        const effort = alternate.thinkingOptionId ? `, effort ${alternate.thinkingOptionId}` : "";
                        message += `\nModel dự phòng được đề xuất: ${alternate.provider}/${alternate.model}${effort}.`;
                      } else {
                        message += "\nKhông tìm được model dự phòng khả dụng.";
                      }
                    }
                    if (text) message += `\n\n${text}`;
                  } else if (failed.length) {
                    message = `chưa nhận được kết quả workflow do lỗi gửi tin (run ${failed.join(", ")}).`;
                  } else {
                    // Quy ước D2: Worker dừng với khối [CẦN QUYẾT ĐỊNH] thì Main hỏi người dùng rồi chuyển câu trả lời.
                    const decision = text && /^\[CẦN QUYẾT ĐỊNH\]\s*$/m.test(text)
                      ? `đã hoàn thành lượt này nhưng CẦN QUYẾT ĐỊNH của người dùng. Hỏi người dùng các câu trong khối [CẦN QUYẾT ĐỊNH] rồi chuyển câu trả lời cho Worker này bằng send_agent_prompt. Chưa báo là xong.`
                      : undefined;
                    message = `${decision ?? "đã hoàn thành. Đọc kết quả dưới đây, kiểm tra lại rồi báo cho người dùng."}\n\n${text ?? "(Không có tin nhắn cuối.)"}`;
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
            await notify([message, notification.modelNotice].filter(Boolean).join("\n\n"), child.id);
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

const modelInput = {
  provider: z.string().trim().min(1).optional().describe("Provider chạy agent (codex hoặc claude). Có thể dùng mặc định của agent."),
  model: z.string().trim().min(1).optional().describe("Tên dòng (opus, sonnet, astra, sol…) để chạy bản mới nhất trên host; ID đầy đủ chỉ khi người dùng chỉ định phiên bản. Có thể dùng dạng provider/model hoặc dùng mặc định của agent."),
  effort: z.string().trim().min(1).optional().describe("Mức suy luận của model. Có thể dùng mặc định của agent. Worker động dùng medium nếu bỏ trống."),
};

const defineWorkflowMakerTool = (watch: NotificationWatcher, resolveWorkerModel: ReturnType<typeof createWorkerModelResolver>, library: Library) => defineAgentTool({
  name: workflowMakerToolName,
  description: "Khởi chạy một WorkFlow Maker riêng trong cùng workspace để tìm hoặc tạo workflow cho task.",
  input: z.object({
    task: z.string().trim().min(1).describe("Mục tiêu, phạm vi và thông tin liên quan để chọn workflow"),
    allowCreation: z.boolean().default(false).describe("Chỉ bật khi được phép lưu workflow mới"),
    ...modelInput,
  }),
  async execute({ task, allowCreation, provider, model, effort }, { agent, paseo, signal }) {
    if (!agent.workspaceId) {
      return { isError: true, text: "Cần có workspace để tạo WorkFlow Maker." };
    }
    if (signal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
    let maker;
    let catalog;
    try {
      maker = await library.agents.resolve(workflowMaker.id, agent.cwd) ?? workflowMaker;
      catalog = workflowCatalog(await library.workflows.guides());
    } catch (error) {
      return { isError: true, text: `Không nạp được WorkFlow Maker. ${(error as Error).message}` };
    }
    const launch = await resolveWorkerModel(paseo, provider, model, effort, { mode: maker.mode, requireEffort: true, defaults: maker });
    if (!launch.config) return { isError: true, text: launch.error };
    if (signal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };

    const notification = notificationFor(agent.id, maker.name, launch, maker.mode);
    const child = await paseo.workspaces.ref(agent.workspaceId).agents.create({
      parent: agent.id,
      title: maker.name,
      background: false,
      config: agentLaunchConfig({ ...maker, ...launch.config }),
      prompt: [
        allowCreation
          ? "Tìm workflow phù hợp. Có thể lưu workflow mới nếu chưa có lựa chọn phù hợp."
          : "Tìm workflow phù hợp. Chỉ đọc các nguồn hiện có.",
        task,
        catalog,
      ].join("\n\n"),
      metadata: { [workflowMakerKey]: true, [notificationKey]: notification },
    });
    watch(paseo, child, notification);
    return { text: `WorkFlow Maker có ID ${child.id}. Plugin sẽ gửi kết quả khi agent hoàn thành.${logModelNotice(launch.notice)}` };
  },
});

const defineReadWorkflowTool = (library: Library) => defineAgentTool({
  name: readWorkflowToolName,
  description: "Liệt kê hoặc đọc workflow mặc định và workflow tuỳ chỉnh trên host của UtraCode khi kho mã hiện tại không có workflow phù hợp.",
  input: z.object({
    id: z.string().trim().min(1).optional().describe("ID workflow (ví dụ code-review). Bỏ trống để liệt kê."),
  }),
  async execute({ id }) {
    try {
      if (id === undefined) {
        const [guides, scripts] = await Promise.all([library.workflows.guides(), library.workflows.scripts()]);
        return { text: [
          ...guides.map(({ id, description }) => `- ${id} — ${description}`),
          ...(scripts.length ? ["", "Script chạy bằng run_workflow:"] : []),
          ...scripts.map(({ id, description }) => `- utracode:${id} — ${description}`),
        ].join("\n") };
      }
      // Workflow hướng dẫn và script có thể trùng ID nên trả cả hai khi cùng tồn tại.
      const workflow = await library.workflows.guide(id);
      const script = (await library.workflows.scripts()).find((entry) => entry.id === id);
      const parts = [
        ...(workflow ? [`Tham chiếu: utracode:${workflow.id}\n\n${workflow.content}`] : []),
        ...(script ? [`Script chạy bằng run_workflow với name utracode:${script.id}\n\n${script.content}`] : []),
      ];
      if (parts.length) return { text: parts.join("\n\n") };
      return { isError: true, text: "Không có workflow với ID này. Gọi công cụ không kèm ID để xem danh sách." };
    } catch (error) {
      return { isError: true, text: `Không đọc được workflow. ${(error as Error).message}` };
    }
  },
});

const workflowFrontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const workflowTeam = z.array(z.object({
  agent: z.string().trim().min(1),
  role: z.string().trim().min(1),
  when: z.string().trim().min(1),
}));
type WorkflowTeam = z.output<typeof workflowTeam>;

async function attachWorkflow(task: string, workflow: string | undefined, cwd: string, { workflows }: Library) {
  if (!workflow) return { prompt: task };
  const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  let reference = workflow.startsWith("utracode:") ? workflow.slice("utracode:".length) : undefined;
  let path = workflow;
  let entry: { agent: string; content: string; team?: WorkflowTeam } | undefined;
  try {
    // ID không kèm tiền tố được tìm trong repo, rồi tới bản tuỳ chỉnh trên host và bản đi kèm.
    if (reference === undefined && slug.test(workflow)) {
      const repoPath = await workflows.repoGuidePath(cwd, workflow);
      if (repoPath) path = repoPath;
      else if (await workflows.guide(workflow)) reference = workflow;
    }
    if (reference !== undefined) entry = slug.test(reference) ? await workflows.guide(reference) : undefined;
  } catch (error) {
    return { error: `Không nạp được workflow ${workflow}. ${(error as Error).message}` };
  }
  if (reference === undefined) {
    const metadata = await readWorkflowMetadata(cwd, path);
    return { prompt: `${task}\n\n## Workflow\n\nĐọc và áp dụng \`${path}\` trước khi thực hiện.`, ...metadata };
  }
  if (!entry) return { error: `Không có workflow mặc định ${workflow}.` };
  const content = entry.team ? guideBody(entry.content) : entry.content;
  return {
    prompt: `${task}\n\n## Workflow utracode:${reference}\n\n${content.trim()}`,
    agentId: entry.agent, team: entry.team, fromLibrary: true,
  };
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

const defineReadAgentReferenceTool = (library: Library) => defineAgentTool({
  name: readAgentReferenceToolName,
  description: "Đọc tệp trong thư mục references/ của một agent UtraCode (repo, rồi bản tuỳ chỉnh trên host, rồi bản đi kèm). Bỏ path để liệt kê tệp.",
  input: z.object({
    agent: z.string().trim().min(1).describe("ID agent, ví dụ bug-fixer."),
    path: z.string().trim().min(1).optional().describe("Đường dẫn tương đối trong references/. Bỏ trống để liệt kê."),
  }),
  async execute({ agent: id, path }, { agent }) {
    try {
      if (path === undefined) {
        const found = await library.agents.references(id, agent.cwd);
        if (!found) return { isError: true, text: `Agent "${id}" không có references.` };
        return { text: [`References của ${id} (${found.source}):`, ...found.files.map((file) => `- ${file}`)].join("\n") };
      }
      const found = await library.agents.readReference(id, path, agent.cwd);
      if (!found) {
        const files = (await library.agents.references(id, agent.cwd))?.files;
        return { isError: true, text: files ? `Không có tệp "${path}" trong references của ${id}. Có: ${files.join(", ")}.` : `Agent "${id}" không có references.` };
      }
      return { text: found.text };
    } catch (error) {
      return { isError: true, text: `Không đọc được references. ${(error as Error).message}` };
    }
  },
});

const defineWorkerTool = (watch: NotificationWatcher, resolveWorkerModel: ReturnType<typeof createWorkerModelResolver>, library: Library) => defineAgentTool({
  name: workerToolName,
  description: "Giao một task hoặc một phần việc độc lập cho Worker con trong workspace hiện tại.",
  input: z.object({
    title: z.string().trim().min(1).describe("Tên ngắn của phần việc"),
    task: z.string().trim().min(1).describe("Handoff: mục tiêu, phạm vi, bối cảnh đã biết và tiêu chí nghiệm thu"),
    workflow: z.string().trim().min(1).optional()
      .describe("Workflow đã chọn: đường dẫn trong repo hoặc tham chiếu utracode:<id>"),
    agent: z.string().trim().min(1).optional()
      .describe("ID agent chuyên trách. Ghi đè agent mặc định của workflow."),
    fork: z.boolean().optional()
      .describe("Cho Worker con thừa kế context gần nhất của agent gọi. Mặc định kế thừa provider/model/effort của agent gọi, có thể ghi đè sang provider khác. Không dùng kèm agent hoặc workflow."),
    allowSubWorkers: z.boolean().optional()
      .describe("Mặc định true. Đặt false thì Worker con này và mọi con cháu không có công cụ create_worker (harness chặn, không chỉ nhắc trong brief)."),
    workspaceId: z.string().trim().min(1).optional()
      .describe("Chỉ Bot: workspace đích trên host này (từ list_workspaces hoặc create_workspace). Bỏ trống = workspace hiện tại."),
    ...modelInput,
  }),
  async execute({ title, task, workflow, agent: explicitAgent, fork, allowSubWorkers, workspaceId, provider, model, effort }, { agent, paseo, signal }) {
    if (agent.metadata[workflowMakerKey] === true) {
      return { isError: true, text: "WorkFlow Maker không giao việc cho Worker." };
    }
    if (fork && (explicitAgent !== undefined || workflow !== undefined)) {
      return { isError: true, text: "fork dùng vai trò Worker động, không nhận agent hoặc workflow. Bỏ fork hoặc bỏ agent/workflow." };
    }
    if (agent.metadata[noSubWorkersKey] === true) {
      return { isError: true, text: "Main đã tắt việc tạo Worker con cho Worker này. Tự xử lý phần việc được giao." };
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
    // Bot giao việc vào workspace của project khác trên cùng host; lớp repo đọc theo thư mục workspace đích.
    let targetWorkspaceId = agent.workspaceId;
    let cwd = agent.cwd;
    if (workspaceId !== undefined && workspaceId !== agent.workspaceId) {
      if (!await createBotIdentity(library.settings).isBot(agent.id, agent.parentAgentId)) {
        return { isError: true, text: "Chỉ Bot được giao việc sang workspace khác. Main và Worker giao trong workspace hiện tại." };
      }
      if (fork) return { isError: true, text: "fork không dùng kèm workspaceId." };
      const target = await paseo.workspaces.ref(workspaceId).refresh().catch(() => null);
      if (!target?.workspaceDirectory) {
        return { isError: true, text: `Không tìm thấy workspace "${workspaceId}" trên host này. Workspace ở host khác: dùng create_workspace và create_agent với serverId.` };
      }
      targetWorkspaceId = workspaceId;
      cwd = target.workspaceDirectory;
    }
    const handoff = await attachWorkflow(task, workflow, cwd, library);
    if (handoff.error !== undefined) return { isError: true, text: handoff.error };

    const agentId = explicitAgent ?? handoff.agentId;
    let profile;
    try {
      profile = agentId === undefined ? undefined : await library.agents.resolve(agentId, cwd);
    } catch (error) {
      return { isError: true, text: `Không nạp được agent "${agentId}". ${(error as Error).message}` };
    }
    // Workflow lưu trên host đã được kiểm tra agent lúc lưu. Thiếu agent nghĩa là agent đã bị xoá sau đó.
    if (handoff.fromLibrary && !explicitAgent && agentId !== worker.id && !profile) {
      return { isError: true, text: `Workflow ${workflow} cần agent "${agentId}" nhưng agent này không còn trên host. Tạo lại agent hoặc sửa workflow trong Settings.` };
    }
    if (explicitAgent && explicitAgent !== worker.id && !profile) {
      return { isError: true, text: `Không có agent với ID "${explicitAgent}".` };
    }
    // Fork kế thừa lựa chọn của agent gọi. Resolver chỉ áp mặc định khi cùng provider.
    let forkDefaults: AgentModelDefaults | undefined;
    if (fork) {
      const snapshot = (await paseo.agents.ref(agent.id).refresh())?.agent;
      const current = modelSelection(snapshot?.model ?? undefined);
      const provider = current.provider ?? snapshot?.provider;
      if (provider === "codex" || provider === "claude") {
        forkDefaults = { provider, model: current.model, effort: snapshot?.thinkingOptionId ?? undefined };
      }
    }
    const launch = await resolveWorkerModel(paseo, provider, model, effort, {
      mode: profile?.mode, requireEffort: Boolean(profile), defaults: profile ?? forkDefaults,
    });
    if (!launch.config) return { isError: true, text: launch.error };
    let forkContext: string | undefined;
    if (fork) {
      try {
        forkContext = (await buildForkContext(paseo.agents.ref(agent.id))).text;
      } catch (error) {
        return { isError: true, text: `Không dựng được context fork. ${(error as Error).message}` };
      }
    }
    let systemPrompt = workerSystemPrompt(profile ?? worker);
    if (profile) {
      try {
        systemPrompt = withReferenceList(systemPrompt, profile.id, (await library.agents.references(profile.id, cwd))?.files ?? []);
      } catch (error) {
        return { isError: true, text: `Không đọc được references của agent "${profile.id}". ${(error as Error).message}` };
      }
    }
    const label = profile ? title : `${title} · ${launch.config.model.replace(/^claude-/, "")}`;
    let prompt = handoff.prompt;
    // Worker con không có công cụ create_worker (tầng cuối hoặc allowSubWorkers=false) không nhận roster và
    // chỉ dẫn gọi member, tránh mâu thuẫn với câu "không tạo agent con" do hook thêm.
    const childCanDelegate = parentDepth + 1 < maxWorkerDepth && allowSubWorkers !== false;
    if (handoff.team?.length && profile && profile.id === handoff.agentId && childCanDelegate) {
      const roster = handoff.team.map(({ agent, role, when }) => `- \`${agent}\` — ${role}. Gọi khi ${when}.`);
      prompt = [prompt, "## Team", roster.join("\n"), teamInstructions].join("\n\n");
    } else if (handoff.team?.length && profile && profile.id === handoff.agentId) {
      prompt += "\n\nWorker này không có công cụ tạo Worker con: tự thực hiện các bước workflow, không điều phối member.";
    } else if (handoff.team?.length && explicitAgent) {
      prompt += "\n\nÁp dụng các bước workflow liên quan trực tiếp đến phần việc trong handoff. Việc điều phối team do lead phụ trách.";
    }
    if (signal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
    const notification = notificationFor(agent.id, `Worker "${title}"`, launch, profile?.mode);
    const child = await paseo.workspaces.ref(targetWorkspaceId).agents.create({
      parent: agent.id,
      title: label,
      background: false,
      prompt,
      ...(forkContext === undefined ? {} : { attachments: [{ type: "text" as const, mimeType: "text/plain" as const, title: "Context fork", text: forkContext, contextKind: "fork" as const }] }),
      config: agentLaunchConfig({ ...launch.config, systemPrompt, id: profile?.id, tools: profile?.tools, disallowedTools: profile?.disallowedTools }),
      metadata: { [workerDepthKey]: parentDepth + 1, [notificationKey]: notification, ...(allowSubWorkers === false ? { [noSubWorkersKey]: true } : {}) },
    });
    watch(paseo, child, notification);
    return {
      text: `Đã tạo Worker tầng ${parentDepth + 1} với ID ${child.id}. Plugin sẽ gửi tin nhắn cho bạn khi Worker hoàn thành, lỗi hoặc cần duyệt quyền. Không cần theo dõi định kỳ.${logModelNotice(launch.notice)}`,
    };
  },
});

export default function contribute(server: PluginServerContext) {
  const controller = new AbortController();
  setMaxListeners(0, controller.signal);
  const library = createLibrary();
  const botIdentity = createBotIdentity(library.settings);
  const botProfileTool = defineBotProfileTool(botIdentity, library.settings);
  // Memory của thư mục Bot chỉ cấp cho Bot đã xác thực; agent khác mở trong thư mục đó không có memory.
  const projectMemory = createProjectMemory({
    settings: library.settings,
    private: { root: botDir(library.dataDir), framing: botMemoryFraming, isOwner: botIdentity.isBot },
  });
  const resolveWorkerModel = createWorkerModelResolver({ disabledProviders: () => library.settings.disabledProviders() });
  const { restore, notifyParentWhenDone, runsForWorker } = createNotificationWatchers(controller.signal, resolveWorkerModel);
  const autoResume = createAutoResume({
    dataDir: library.dataDir, settings: library.settings, isExcluded: (metadata) => metadata[workflowMakerKey] === true,
  });
  // RPC cũng đưa PaseoApi vào: sau khi khởi động lại, dòng Bot trên sidebar thường gọi trước mọi hook.
  const rpc = {
    handle(contract: PluginRpcContract<z.ZodType, z.ZodType>, handler: (input: unknown, context: PluginHandlerContext) => never) {
      server.handle(contract, (input, context) => {
        autoResume.wake(context?.paseo);
        return handler(input, context);
      });
    },
  } as Pick<PluginServerContext, "handle">;
  registerLibraryRpc(rpc, library);
  registerMemoryRpc(rpc, library.settings);
  registerAutoResumeRpc(rpc, autoResume);
  registerBotRpc(rpc, { dataDir: library.dataDir, identity: botIdentity, settings: library.settings });
  const createWorkflowMaker = defineWorkflowMakerTool(notifyParentWhenDone, resolveWorkerModel, library);
  const createWorker = defineWorkerTool(notifyParentWhenDone, resolveWorkerModel, library);
  const readWorkflow = defineReadWorkflowTool(library);
  const readAgentReference = defineReadAgentReferenceTool(library);
  const runsReady = markInterruptedRuns().then(() => pruneRuns()).then(() => {}).catch((error) => {
    console.error("[UtraCode] Không dọn được run workflow lúc khởi động.", error);
  });
  const runWorkflow = defineRunWorkflowTool(controller.signal, runsForWorker, library, runsReady);
  const readWorkflowResult = defineReadWorkflowResultTool(runsReady);

  // SDK cấp PaseoApi qua ngữ cảnh hook. Lượt đang chạy có thể kết thúc mà không mở lại phiên.
  const connect = (paseo: ToolContext["paseo"]) => {
    restore(paseo);
    autoResume.wake(paseo);
  };
  const removeTurnBeforeHook = server.addHook("agent.turn.before", async (_, { paseo }) => connect(paseo));
  const removeArchiveHook = server.addHook("agent.archive.after", async (event, { paseo }) => {
    connect(paseo);
    autoResume.archived(event);
  });
  const removeTurnAfterHook = server.addHook("agent.turn.after", async (event, { paseo }) => {
    connect(paseo);
    autoResume.turnEnded(event);
    const { agent, turnId } = event;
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
    connect(paseo);
    const prompt = request.config.systemPrompt;
    if (typeof prompt !== "string") return;
    // Tương thích với profile cũ do plugin từng cài trên host: agent tạo từ đó vẫn được đặt đúng tầng Worker.
    // Plugin không còn cài profile mới. Hook này chỉ nhận diện prompt cũ cho đến khi người dùng gỡ profile.
    const definitions: { id: string; systemPrompt: string; tools?: readonly string[]; disallowedTools: readonly string[] }[] =
      Object.values(agentProfiles);
    try {
      definitions.push(...await library.agents.hostDefinitions());
    } catch (error) {
      console.error("[UtraCode] Chưa đọc được agent tuỳ chỉnh, chỉ dùng bản đi kèm.", error);
    }
    // Prompt có thể ở dạng cũ (câu `tools` ghép lúc parse, trước khi chuyển sang lúc launch) hoặc dạng mới.
    // Cả hai cho cùng chuỗi vì câu nhắc giữ nguyên nội dung; kiểm cả hai provider và dạng chưa ghép.
    // Ngoài ra thân prompt của vài agent đã đổi so với bản phát hành đầu (b5fd7a3), nên thêm các bản đó.
    const forms = (profile: { id: string; systemPrompt: string; tools?: readonly string[]; disallowedTools?: readonly string[] }) => [
      profile.systemPrompt,
      withToolRestrictions(profile.systemPrompt, profile.disallowedTools ?? []),
      ...["claude", "codex"].map((provider) => withToolRestrictions(profile.systemPrompt, { ...profile, provider, agentId: profile.id })),
    ];
    const known = [...definitions, ...legacySystemPrompts];
    const isWorkflowMaker = known.some((profile) => profile.id === workflowMaker.id && forms(profile).includes(prompt));
    if (isWorkflowMaker) {
      return { ...request, metadata: { ...request.metadata, [workflowMakerKey]: true } };
    }
    if (request.metadata?.[workerDepthKey] !== undefined) return;
    const isSpecialist = known.some((profile) =>
      profile.id !== workflowMaker.id && [profile.systemPrompt, forms(profile)[2]]
        .some((base) => prompt.startsWith(`${base}\n\n${workerHandoff}\n\n`)),
    );
    if (!isSpecialist) return;

    return {
      ...request,
      metadata: { [workerDepthKey]: 1, ...request.metadata },
    };
  });

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    connect(paseo);
    if (request.purpose !== "interactive") return;
    const result = await tierLaunch(request);
    // Bot là một Main đặc biệt: thêm vai trò Bot sau hướng dẫn Main.
    const isBot = await botIdentity.isBot(request.agentId, request.labels?.[parentLabel]);
    const bot = isBot ? botInstructions(await library.settings.botProfile()) : undefined;
    // Project memory cho mọi agent tương tác có workspace, trừ agent nền (gồm bước agent() của workflow script); Bot nhận Bot memory.
    const memory = await projectMemory.launch(request, paseo);
    if (!memory && !bot) return result;
    return {
      ...result,
      tools: [...result.tools, ...(memory?.tools ?? []), ...(isBot ? [botProfileTool] : [])],
      appendSystemPrompt: [...(result.appendSystemPrompt ?? []), ...(bot ? [bot] : []), ...(memory ? [memory.prompt] : [])],
    };
  });

  async function tierLaunch(request: PluginSessionOpenRequest) {
    const disabledNotice = providerNotice(await library.settings.disabledProviders().catch(() => []));
    const tools = [...request.tools, readWorkflow, readAgentReference];
    if (request.workspaceId && canRunWorkflow(request.metadata)) tools.push(runWorkflow, readWorkflowResult);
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
          ...(disabledNotice ? [disabledNotice] : []),
        ],
      };
    }

    const canDelegate = depth < maxWorkerDepth && request.metadata[noSubWorkersKey] !== true;
    const instructions = workerTierInstructions(depth, canDelegate);
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), instructions, ...(disabledNotice ? [disabledNotice] : [])],
      tools: canDelegate ? [...tools, createWorker] : tools,
    };
  }

  return () => {
    controller.abort();
    removeArchiveHook();
    removeTurnAfterHook();
    removeTurnBeforeHook();
    removeOpenHook();
    removeCreateHook();
    // Paseo chờ cleanup trước khi dừng tiến trình plugin: ghi xong danh sách agent đang chờ chạy tiếp.
    return autoResume.close();
  };
}
