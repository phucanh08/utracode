import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Hợp đồng client/server cho tab Tự chạy tiếp. Logic ở server/auto-resume/.
export const autoResumeWait = z.object({
  id: z.string(),
  agentId: z.string(),
  title: z.string(),
  // limit: hết giới hạn sử dụng. transient: API hoặc mạng lỗi tạm thời.
  kind: z.enum(["limit", "transient"]),
  error: z.string(),
  resumeAt: z.string(),
  phase: z.enum(["waiting", "sent"]),
});
export type AutoResumeWait = z.output<typeof autoResumeWait>;

const status = z.object({ enabled: z.boolean(), waits: z.array(autoResumeWait) });

export const autoResumeStatusRpc = defineRpc({ name: "auto-resume.status", input: z.object({}), output: status });
// Tắt thì bỏ mọi lượt đang chờ.
export const saveAutoResumeRpc = defineRpc({ name: "auto-resume.save", input: z.object({ enabled: z.boolean() }), output: status });
export const cancelAutoResumeRpc = defineRpc({ name: "auto-resume.cancel", input: z.object({ id: z.string().min(1) }), output: status });
