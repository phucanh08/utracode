import type { PaseoAgentHandle } from "@getpaseo/client";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { redactSecrets } from "./redact.ts";

// Trần tổng của context fork và của từng mục (byte UTF-8).
export const forkContextLimit = 100 * 1024;
const entryLimit = 8 * 1024;
const pageSize = 100;
const maxPages = 50;
const header = "## Context fork từ agent cha\n\nDưới đây là phần gần nhất của hội thoại agent cha (cũ → mới). Dùng làm bối cảnh, không lặp lại công việc đã xong.";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

// Cắt theo byte, giữ phần đầu, không làm hỏng ký tự đa byte.
function clip(text: string, limit: number) {
  if (bytes(text) <= limit) return text;
  let end = Math.min(text.length, limit);
  while (end > 0 && bytes(text.slice(0, end)) > limit) end--;
  return text.slice(0, end);
}

export function renderForkItem(item: AgentTimelineItem): string | undefined {
  switch (item.type) {
    case "user_message": return `[Người dùng] ${item.text}`;
    case "assistant_message": return `[Agent] ${item.text}`;
    case "tool_call": return `[Công cụ ${item.name}: ${item.status}]`;
    default: return undefined;
  }
}

/**
 * Chọn các dòng gần nhất sao cho tổng không vượt `limit`. Đầu vào theo thứ tự cũ → mới.
 * Trả theo cùng thứ tự, kèm cờ `truncated` khi có phần cũ bị bỏ.
 */
export function selectRecentLines(lines: string[], limit = forkContextLimit) {
  const marker = "[…đã lược phần cũ hơn…]";
  let used = bytes(header) + bytes(marker) + 4;
  const kept: string[] = [];
  for (let index = lines.length - 1; index >= 0; index--) {
    const room = limit - used - 1;
    if (room <= 0) break;
    // Redact trước khi cắt để secret không bị cắt dở thành mảnh không khớp mẫu.
    const source = redactSecrets(lines[index]);
    let line = clip(source, Math.min(entryLimit, room));
    if (line.length < source.length) line += " […]";
    const size = bytes(line) + 1;
    if (used + size > limit) break;
    kept.push(line);
    used += size;
  }
  kept.reverse();
  return { lines: kept, truncated: kept.length < lines.length, marker };
}

export function formatForkContext(lines: string[], limit = forkContextLimit, olderOmitted = false) {
  const { lines: kept, truncated, marker } = selectRecentLines(lines, limit);
  return [header, ...(truncated || olderOmitted ? [marker] : []), ...kept].join("\n");
}

/** Dựng context fork từ timeline của agent gọi: đọc ngược từ cuối cho tới khi đủ trần. */
export async function buildForkContext(agent: PaseoAgentHandle, limit = forkContextLimit) {
  // Gom mới → cũ, dừng khi đã có đủ dữ liệu cho trần để khỏi đọc toàn bộ lịch sử.
  const newestFirst: string[] = [];
  let total = 0;
  let page = await agent.timeline.refetch({ direction: "tail", limit: pageSize, wholeTurns: true });
  for (let pages = 0; ; pages++) {
    if (page.error) throw new Error(page.error);
    for (const { item } of [...page.entries].reverse()) {
      const line = renderForkItem(item);
      if (line === undefined) continue;
      newestFirst.push(line);
      total += Math.min(bytes(line), entryLimit) + 1;
    }
    if (total >= limit || !page.hasOlder || !page.startCursor || pages + 1 >= maxPages) break;
    const next = await agent.timeline.refetch({
      direction: "before", cursor: page.startCursor, limit: pageSize, wholeTurns: true,
    });
    if (!next.error && (next.staleCursor || next.epoch !== page.epoch)) break;
    page = next;
  }
  const lines = newestFirst.reverse();
  // page.hasOlder: còn lịch sử chưa đọc do đã đủ trần hoặc hết giới hạn trang.
  const text = formatForkContext(lines, limit, page.hasOlder);
  return { text, bytes: bytes(text) };
}
