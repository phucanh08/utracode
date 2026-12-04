import { randomUUID } from "node:crypto";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { workerDepthKey } from "../../shared/profiles.ts";
import { workflowMetadataKey } from "./agents.ts";
import { readResult, readRun, readSteps, type RunStep } from "./run-store.ts";
import { notifyAgent } from "../notify.ts";
import { registerRun, runWorkflow, splitsPair } from "./runner.ts";
import { loadWorkflow } from "./source.ts";
import type { Library } from "../library/index.ts";

export function canRunWorkflow(metadata: Record<string, unknown>) {
  const depth = metadata[workerDepthKey];
  return metadata[workflowMetadataKey] === undefined && metadata["utracode.workflowMaker"] !== true
    && (depth === undefined || depth === 1);
}

type AgentSnapshotLike = {
  workspaceId?: string | null;
  labels?: Record<string, string> | null;
  parentAgentId?: string | null;
};

/** Snapshot thật của Paseo lưu agent cha ở label; parentAgentId chỉ là dự phòng. */
export const parentAgentLabel = "paseo.parent-agent-id";
function parentOf(snapshot: AgentSnapshotLike) {
  return snapshot.labels?.[parentAgentLabel] ?? snapshot.parentAgentId ?? undefined;
}

export type WorkflowRunState ="running" | "delivery_failed";

export function defineRunWorkflowTool(
  pluginSignal: AbortSignal,
  runsForWorker: (agentId: string, metadata: Record<string, unknown>) => Map<string, WorkflowRunState> | undefined,
  library: Library,
  runsReady: Promise<void>,
) {
  const active = new Map<string, {
    callerId: string; workspaceId: string; controller: AbortController; done: Promise<void>; abortReason?: string;
  }>();
  return defineAgentTool({
    name: "run_workflow",
    description: "Chạy workflow script để điều phối agent. Workflow đi kèm: utracode:review-verify (review diff và kiểm chứng finding). Dùng read_workflow để xem các script khác trên host.",
    input: z.strictObject({
      name: z.string().trim().min(1).optional().describe("Tên script trong .utracode/workflows, script tuỳ chỉnh trên host hoặc tham chiếu utracode:<tên>"),
      scriptPath: z.string().trim().min(1).optional().describe("Đường dẫn tuyệt đối hoặc tương đối tới tệp .workflow.js"),
      args: z.json().optional().describe("Giá trị JSON truyền cho script. Với utracode:review-verify, truyền reviewer và verifier, mỗi bên gồm provider, model và effort. Chọn hai provider khác nhau. scope là tùy chọn."),
      resumeFromRunId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).optional().describe("Chạy script hiện tại với cache của run trước. Cache theo opts yêu cầu, kể cả kết quả model dự phòng. Cache dùng 0 token nên budget.spent() có thể khiến script rẽ nhánh khác."),
      budget: z.strictObject({
        maxTokens: z.number().int().nonnegative().optional().describe("Ngân sách token của run, mặc định 2 triệu"),
      }).optional(),
    }).refine(({ name, scriptPath }) => Boolean(name) !== Boolean(scriptPath), "Chọn đúng một tham số name hoặc scriptPath."),
    async execute({ name, scriptPath, args, budget, resumeFromRunId }, { agent, paseo, signal }) {
      if (!canRunWorkflow(agent.metadata)) {
        return { isError: true, text: "Chỉ Main và Worker tầng 1 được chạy workflow." };
      }
      if (!agent.workspaceId) return { isError: true, text: "Cần có workspace để chạy workflow." };

      const workspaceId = agent.workspaceId;
      try {
        if (args !== undefined && Buffer.byteLength(JSON.stringify(args)) > 128 * 1024) {
          return { isError: true, text: "args vượt giới hạn 128 KiB." };
        }
        const workflow = await loadWorkflow(agent.cwd, { name, scriptPath }, library.workflows.customScript);
        await runsReady;
        if (signal.aborted || pluginSignal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
        let cache: Map<string, RunStep> | undefined;
        const runId = randomUUID();
        let supersededCaller: string | undefined;
        if (resumeFromRunId) {
          const live = active.get(resumeFromRunId);
          const source = live ?? await readRun(resumeFromRunId);
          if (!source || source.workspaceId !== workspaceId) throw new Error("Không tìm thấy run trong workspace hiện tại.");
          let ancestor: string | null | undefined = source.callerId;
          const seen = new Set<string>();
          while (ancestor && ancestor !== agent.id && !seen.has(ancestor)) {
            seen.add(ancestor);
            const snapshot: AgentSnapshotLike | undefined = (await paseo.agents.ref(ancestor).refresh())?.agent;
            ancestor = snapshot?.workspaceId === workspaceId ? parentOf(snapshot) : undefined;
          }
          if (ancestor !== agent.id) throw new Error("Chỉ người tạo run hoặc tổ tiên của họ được resume.");
          if (live) {
            live.abortReason = `Bị huỷ để resume bởi run ${runId}.`;
            live.controller.abort();
            await live.done;
            if (live.callerId !== agent.id) supersededCaller = live.callerId;
          } else if ("status" in source && source.status === "running") {
            throw new Error("Không xác nhận được run cũ đã dừng.");
          }
          cache = new Map((await readSteps(resumeFromRunId)).map(step => [step.key, step]));
        }
        if (signal.aborted || pluginSignal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
        // Lỗi lưu run (tạo thư mục, dọn run cũ) phải về agent gọi, không chỉ nằm trong log.
        await registerRun({ runId, callerId: agent.id, workspaceId, workflow });
        if (supersededCaller && resumeFromRunId) {
          const message = `Run ${resumeFromRunId} bị huỷ để resume bởi run ${runId}.`;
          await notifyAgent(paseo, supersededCaller, message, agent.id).catch((error) => {
            console.error(`[UtraCode] Chưa báo được cho agent ${supersededCaller} về run bị huỷ.`, error);
          });
        }
        const runs = runsForWorker(agent.id, agent.metadata);
        runs?.set(runId, "running");
        const controller = new AbortController();
        const entry: { abortReason?: string } = {};
        const onPluginStop = () => controller.abort();
        pluginSignal.addEventListener("abort", onPluginStop, { once: true });
        const done = new Promise<void>((start) => setImmediate(start)).then(() =>
          runWorkflow({
            paseo, callerId: agent.id, workspaceId, runId, runRegistered: true, workflow, args,
            permissionParentId: agent.metadata[workerDepthKey] === 1 ? parentOf(agent) : undefined,
            maxTokens: budget?.maxTokens,
            cache, signal: controller.signal, abortReason: () => entry.abortReason,
            resolveAgent: (id) => library.agents.resolve(id, agent.cwd),
            listReferences: async (id) => (await library.agents.references(id, agent.cwd))?.files ?? [],
            disabledProviders: () => library.settings.disabledProviders(),
          })).then(() => {
            runs?.delete(runId);
          }).catch((error) => {
            runs?.set(runId, "delivery_failed");
            console.error(`[UtraCode] Lỗi khi báo kết quả workflow (run ${runId}).`, error);
          }).finally(() => {
            active.delete(runId);
            pluginSignal.removeEventListener("abort", onPluginStop);
          });
        active.set(runId, Object.assign(entry, { workspaceId, callerId: agent.id, controller, done }));
        return {
          text: `Đã nhận workflow "${workflow.meta.name}" (run ${runId}). Plugin sẽ gửi kết quả qua tin [UtraCode].`,
          structuredContent: {
            runId,
            workflow: workflow.meta.name,
            message: "Plugin sẽ gửi kết quả qua tin [UtraCode].",
          },
        };
      } catch (error) {
        return { isError: true, text: `Không nạp được workflow. ${String(error)}` };
      }
    },
  });
}

export function defineReadWorkflowResultTool(runsReady: Promise<void>) {
  const maxPageLength = 32 * 1024;
  return defineAgentTool({
    name: "read_workflow_result",
    description: "Đọc một đoạn JSON kết quả workflow trong workspace hiện tại. Dùng nextOffset để đọc tiếp.",
    input: z.strictObject({
      runId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
      offset: z.number().int().nonnegative().default(0).describe("Vị trí bắt đầu theo đơn vị UTF-16, tính từ 0"),
      limit: z.number().int().min(1).max(maxPageLength).default(maxPageLength),
    }),
    async execute({ runId, offset, limit }, { agent }) {
      if (!agent.workspaceId) return { isError: true, text: "Cần có workspace để đọc kết quả workflow." };
      try {
        await runsReady;
        const run = await readRun(runId);
        if (!run || run.workspaceId !== agent.workspaceId) {
          return { isError: true, text: "Không tìm thấy run trong workspace hiện tại." };
        }
        const result = run.status === "done" ? await readResult(runId) : undefined;
        if (!result) return { isError: true, text: "Run chưa có kết quả." };
        const json = JSON.stringify(result.value);
        if (splitsPair(json, offset)) --offset;
        let end = Math.min(json.length, offset + limit);
        if (splitsPair(json, end)) end += end === offset + 1 ? 1 : -1;
        const text = json.slice(offset, end);
        return {
          text,
          // Client MCP ưu tiên structuredContent, nên đoạn JSON phải nằm ở đây (text giữ cho client chỉ đọc text).
          structuredContent: { runId, offset, nextOffset: end < json.length ? end : null, totalLength: json.length, chunk: text },
        };
      } catch (error) {
        return { isError: true, text: `Không đọc được kết quả workflow. ${String(error)}` };
      }
    },
  });
}
