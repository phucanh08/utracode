import { randomUUID } from "node:crypto";
import type { PaseoAgentHandle, PaseoApi } from "@getpaseo/client";
import type { AgentTimelineItem, JsonValue } from "@getpaseo/protocol/agent-types";

const pendingKey = "utracode.pendingMessages";
const updates = new Map<string, Promise<void>>();

export function pendingMessageIds(metadata?: Record<string, unknown> | null): string[] {
  const value = metadata?.[pendingKey];
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function updatePending(
  agent: PaseoAgentHandle,
  update: (ids: string[]) => string[],
  metadata: Record<string, JsonValue> = {},
) {
  // Hai member có thể báo cùng lúc. Luôn đọc metadata mới nhất trong cùng hàng đợi ghi.
  const task = (updates.get(agent.id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const snapshot = (await agent.refresh())?.agent;
    if (!snapshot) throw new Error(`Không tìm thấy agent ${agent.id}.`);
    const ids = pendingMessageIds(snapshot.metadata);
    const next = update(ids);
    if (next !== ids || Object.keys(metadata).length) {
      await agent.setMetadata({ ...metadata, [pendingKey]: next });
    }
  });
  updates.set(agent.id, task);
  return task.finally(() => {
    if (updates.get(agent.id) === task) updates.delete(agent.id);
  });
}

export function clearPendingMessages(agent: PaseoAgentHandle, receipts: ReadonlySet<string>, metadata?: Record<string, JsonValue>) {
  return updatePending(agent, (ids) => ids.some((id) => receipts.has(id))
    ? ids.filter((id) => !receipts.has(id))
    : ids, metadata);
}

export async function notifyAgent(paseo: PaseoApi, agentId: string, text: string, sourceAgentId?: string, messageId: string = randomUUID()) {
  const agent = paseo.agents.ref(agentId);
  await updatePending(agent, (ids) => ids.includes(messageId) ? ids : [...ids, messageId]);
  try {
    await agent.send(`[UtraCode] ${text}`, { sourceAgentId, messageId, activeTurnBehavior: "queue" });
  } catch (error) {
    await clearPendingMessages(agent, new Set([messageId]));
    throw error;
  }
}

type Timeline = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>;

function receiptIds(item: AgentTimelineItem) {
  if (item.type === "user_message") return [item.messageId, item.clientMessageId];
  if (item.type !== "tool_call" || item.name !== "agent_message" || item.status !== "completed") return [];
  const message = item.agentMessage;
  if (message?.event !== "message" || !message.text.startsWith("[UtraCode] ")) return [];
  const prefix = "paseo-agent-message:";
  const callId = item.callId.startsWith(prefix) ? item.callId.slice(prefix.length) : undefined;

  // Tin kết thúc worker dùng ID nguồn làm messageId. Tin chờ quyền từ cùng worker dùng ID khác.
  const sender = message.sender.id;
  const header = message.text.split("\n", 1)[0];
  const terminal = header.match(/ \(ID ([^()]+)\) (?:đã hoàn thành\.|gặp lỗi:|chưa nhận được kết quả workflow|đã hết thời gian theo dõi)/);
  return terminal?.[1] === sender ? [callId, sender] : [callId];
}

export async function findMessageReceipts(
  agent: PaseoAgentHandle,
  ids: string[],
  tail: Timeline,
  activeTurnId?: string | null,
) {
  const remaining = new Set(ids);
  const received = new Set<string>();
  let latestReceiptSeq = 0;
  let page = tail;
  while (remaining.size) {
    for (const { item, turnId, seqEnd } of page.entries) {
      if (!turnId || turnId === activeTurnId) continue;
      for (const id of receiptIds(item)) {
        if (id && remaining.delete(id)) {
          received.add(id);
          latestReceiptSeq = Math.max(latestReceiptSeq, seqEnd);
        }
      }
    }
    if (!remaining.size || !page.hasOlder || !page.startCursor) break;
    page = await agent.timeline.refetch({
      direction: "before", cursor: page.startCursor, limit: 100, wholeTurns: true,
    });
    if (page.error) throw new Error(page.error);
    if (page.staleCursor || page.epoch !== tail.epoch) break;
  }
  return { received, latestReceiptSeq, complete: remaining.size === 0 };
}
