import { z } from "zod";
import { readContained, writeContained } from "../library/files.ts";

const fileName = "auto-resume.json";

const wait = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  title: z.string(),
  cwd: z.string(),
  // Schedule đã tạo agent này. Heartbeat gửi vào agent có sẵn nên không có.
  scheduleId: z.string().nullable(),
  kind: z.enum(["limit", "transient"]),
  error: z.string(),
  failedAt: z.iso.datetime(),
  resetsAt: z.iso.datetime().nullable(),
  resumeAt: z.iso.datetime(),
  // waiting: chờ resumeAt. sent: đã gửi tin tiếp tục (hoặc chạy lại schedule), chờ lượt đó kết thúc.
  phase: z.enum(["waiting", "sent"]),
  sentAt: z.iso.datetime().nullable(),
  // Cùng id tạo ra ID tin nhắn, nên gửi lại trong một vòng luôn là cùng một tin.
  round: z.number().int().nonnegative(),
  // Số lần tiếp tục liên tiếp không có tiến triển.
  attempts: z.number().int().nonnegative(),
  // Agent đã trả lời hoặc gọi tool trước khi dừng.
  worked: z.boolean(),
  // Plugin đã gửi vào agent mà schedule archive, nên phải archive lại khi xong.
  unarchived: z.boolean(),
  // Thư mục của lượt schedule không còn: chạy lại schedule thay vì gửi vào agent.
  rerun: z.boolean(),
});

// Một agent đang chờ chạy tiếp. Mỗi agent, và mỗi schedule, có tối đa một bản ghi.
export type Wait = z.output<typeof wait>;

export function createWaitStore(dataDir: string) {
  return {
    async load(): Promise<Wait[]> {
      const text = await readContained(dataDir, [fileName]);
      const value: unknown = text ? JSON.parse(text) : [];
      // Bỏ riêng bản ghi lỗi để các agent khác vẫn được chạy tiếp.
      return (Array.isArray(value) ? value : []).flatMap((entry) => {
        const parsed = wait.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      });
    },
    save: (waits: readonly Wait[]) => writeContained(dataDir, [fileName], JSON.stringify(waits, null, 2) + "\n", true),
  };
}
