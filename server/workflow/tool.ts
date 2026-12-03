import { randomUUID } from "node:crypto";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { workerDepthKey } from "../../shared/profiles.ts";
import { workflowMetadataKey } from "./agents.ts";
import { runWorkflow } from "./runner.ts";
import { loadWorkflow } from "./source.ts";

export function canRunWorkflow(metadata: Record<string, unknown>) {
  const depth = metadata[workerDepthKey];
  return metadata[workflowMetadataKey] === undefined && metadata["utracode.workflowMaker"] !== true
    && (depth === undefined || depth === 1);
}

export type WorkflowRunState = "running" | "delivery_failed";

export function defineRunWorkflowTool(
  pluginSignal: AbortSignal,
  runsForWorker: (agentId: string, metadata: Record<string, unknown>) => Map<string, WorkflowRunState> | undefined,
) {
  return defineAgentTool({
    name: "run_workflow",
    description: "Chạy workflow script để điều phối agent. Workflow đi kèm: utracode:review-verify (review diff và kiểm chứng finding).",
    input: z.strictObject({
      name: z.string().trim().min(1).optional().describe("Tên script trong .utracode/workflows hoặc tham chiếu utracode:<tên>"),
      scriptPath: z.string().trim().min(1).optional().describe("Đường dẫn tuyệt đối hoặc tương đối tới tệp .workflow.js"),
      args: z.json().optional().describe("Giá trị JSON truyền cho script qua args"),
      budget: z.strictObject({
        maxTokens: z.number().int().nonnegative().optional().describe("Ngân sách token của run, mặc định 2 triệu"),
      }).optional(),
    }).refine(({ name, scriptPath }) => Boolean(name) !== Boolean(scriptPath), "Chọn đúng một tham số name hoặc scriptPath."),
    async execute({ name, scriptPath, args, budget }, { agent, paseo, signal }) {
      if (!canRunWorkflow(agent.metadata)) {
        return { isError: true, text: "Chỉ Main và Worker tầng 1 được chạy workflow." };
      }
      if (!agent.workspaceId) return { isError: true, text: "Cần có workspace để chạy workflow." };

      const workspaceId = agent.workspaceId;
      try {
        if (args !== undefined && Buffer.byteLength(JSON.stringify(args)) > 128 * 1024) {
          return { isError: true, text: "args vượt giới hạn 128 KiB." };
        }
        const workflow = await loadWorkflow(agent.cwd, { name, scriptPath });
        if (signal.aborted || pluginSignal.aborted) return { isError: true, text: "Yêu cầu đã bị hủy." };
        const runId = randomUUID();
        const runs = runsForWorker(agent.id, agent.metadata);
        runs?.set(runId, "running");
        setImmediate(() => {
          void runWorkflow({
            paseo, callerId: agent.id, workspaceId, runId, workflow, args,
            permissionParentId: agent.metadata[workerDepthKey] === 1 ? agent.parentAgentId : undefined,
            maxTokens: budget?.maxTokens,
            signal: pluginSignal,
          }).then(() => {
            runs?.delete(runId);
          }).catch((error) => {
            runs?.set(runId, "delivery_failed");
            console.error(`[UtraCode] Lỗi khi báo kết quả workflow (run ${runId}).`, error);
          });
        });
        return {
          text: `Đã nhận workflow "${workflow.meta.name}" (run ${runId}). Plugin sẽ gửi kết quả qua tin [UtraCode].`,
          structuredContent: { runId },
        };
      } catch (error) {
        return { isError: true, text: `Không nạp được workflow. ${String(error)}` };
      }
    },
  });
}
