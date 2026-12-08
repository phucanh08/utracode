import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Hợp đồng client/server cho màn Bot. Logic ở server/bot/.
export const botProfile = z.object({
  name: z.string().trim().min(1, "Đặt tên cho Bot.").max(40, "Tối đa 40 ký tự."),
  icon: z.string().trim().max(16, "Icon là một emoji ngắn."),
});

export const botRow = z.object({
  agentId: z.string(),
  title: z.string(),
  // waiting: chờ duyệt quyền; error: lỗi; finished: xong mà người dùng chưa xem; running; idle.
  state: z.enum(["waiting", "error", "finished", "running", "idle"]),
  workspaceId: z.string().nullable(),
  cwd: z.string(),
  updatedAt: z.string().nullable(),
});
export type BotRow = z.output<typeof botRow>;

export const botStatusRpc = defineRpc({
  name: "bot.status",
  input: z.object({}),
  output: z.object({
    profile: z.object({ name: z.string(), icon: z.string() }),
    agentId: z.string().nullable(),
    needsYou: z.array(botRow),
    working: z.array(botRow),
  }),
});
export const saveBotProfileRpc = defineRpc({
  name: "bot.profile.save",
  input: botProfile,
  output: z.object({ name: z.string(), icon: z.string() }),
});
// Tìm Bot đang sống hoặc tạo mới trong thư mục Bot; client mở agent này.
export const openBotRpc = defineRpc({
  name: "bot.open",
  // prompt: gợi ý người dùng bấm, gửi cho Bot như tin nhắn bình thường.
  input: z.object({ prompt: z.string().max(2000).optional() }),
  output: z.object({ agentId: z.string(), created: z.boolean() }),
});
// Archive agent Bot, giữ memory. Lần mở sau tạo agent mới đọc lại memory.
export const clearBotRpc = defineRpc({
  name: "bot.clear",
  input: z.object({}),
  output: z.object({ archived: z.number() }),
});
