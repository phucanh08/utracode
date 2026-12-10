import { execFile } from "node:child_process";
import { z } from "zod";

const inspectTimeoutMs = 30_000;
// Daemon từ chối run-once ngay, còn nhận thì chỉ trả lời khi run xong. Im lặng quá mức này nghĩa là đã nhận.
const acceptedAfterMs = 15_000;

const scheduleSchema = z.object({
  status: z.string(),
  runs: z.array(z.object({ startedAt: z.string() })).default([]),
});

export type Schedules = {
  // null khi schedule không còn.
  inspect(id: string): Promise<z.output<typeof scheduleSchema> | null>;
  // Trả về khi daemon đã nhận, không chờ run xong.
  runOnce(id: string): Promise<void>;
};

// PaseoApi không có schedule, nên gọi CLI mà daemon khai trong PASEO_CLI. Tham số truyền dạng mảng, không qua shell.
export function createCliSchedules(env: NodeJS.ProcessEnv = process.env): Schedules {
  function run(command: string, id: string, options: { timeout?: number }) {
    const cli = env.PASEO_CLI;
    if (!cli) throw new Error("Không có PASEO_CLI để gọi schedule.");
    // ID lấy từ label của agent; chặn giá trị bị CLI hiểu thành tuỳ chọn.
    if (!/^[A-Za-z0-9][\w-]*$/.test(id)) throw new Error("ID schedule không hợp lệ.");
    const home = env.PASEO_HOME ? ["--home", env.PASEO_HOME] : [];
    return new Promise<string>((resolve, reject) => {
      const child = execFile(cli, ["schedule", command, id, "--json", ...home], { env, maxBuffer: 64 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${stdout}\n${stderr}`.trim() || error.message));
        else resolve(stdout);
      });
      child.unref();
    });
  }

  return {
    async inspect(id) {
      try {
        return scheduleSchema.parse(JSON.parse(await run("inspect", id, { timeout: inspectTimeoutMs })));
      } catch (error) {
        if (/schedule not found/i.test(String(error))) return null;
        throw error;
      }
    },
    async runOnce(id) {
      let timer: NodeJS.Timeout | undefined;
      const accepted = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, acceptedAfterMs);
      });
      // Không giết CLI khi hết thời gian chờ: nó tự thoát, còn run chạy trong daemon.
      const finished = run("run-once", id, {}).then(() => {}, (error) => {
        if (!/already running/i.test(String(error))) throw error;
      });
      finished.catch(() => {});
      await Promise.race([finished, accepted]).finally(() => clearTimeout(timer));
    },
  };
}
