import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginHookPayload } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { AutoResumeWait } from "../../shared/auto-resume.ts";
import { workerDepthKey } from "../../shared/profiles.ts";
import type { Settings } from "../library/settings.ts";
import { redactSecrets } from "../redact.ts";
import { classifyFailure, type TurnFailure } from "./classify.ts";
import { createCliSchedules, type Schedules } from "./schedules.ts";
import { createWaitStore, type Wait } from "./store.ts";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;
// Provider làm tròn giờ mở lại và đồng hồ hai bên lệch nhau.
const resetMargin = minute;
// Giờ mở lại gần hơn mức này, sau khi đã tiếp tục hụt, có thể là giờ không bao giờ dời đi.
const distantReset = 5 * minute;
const transientDelays = [minute, 3 * minute, 10 * minute, 30 * minute];
const longestTransientDelay = hour;
const firstLimitDelay = 30 * minute;
const longestLimitDelay = 24 * hour;
const maxAttempts = 12;
// API lỗi ngay sau vài tool call cũng là "có tiến triển". Lượt tiếp tục phải chạy được chừng này mới đếm lại từ 0,
// để một agent lần nào cũng lỗi không bị gọi lại mỗi phút mãi.
const steadyTurn = 10 * minute;
const gaveUp = `đã thử ${maxAttempts} lần liên tiếp không có tiến triển`;
// Timer của Node đứng khi máy ngủ, nên đọc giờ tường ít nhất mỗi phút.
const clockCheck = minute;
const stagger = 10 * second;
// Tin đã gửi mà agent vẫn rảnh và không có lượt nào nhận nó sau mức này là tin bị từ chối.
const stuckAfter = 3 * minute;
// Daemon archive agent của schedule ngay sau lượt; archive muộn hơn là do người dùng.
const daemonArchiveWindow = 5 * minute;
const rerunLifetime = 24 * hour;

const scheduleLabel = "paseo.schedule-id";
const parentLabel = "paseo.parent-agent-id";
const prefix = "[UtraCode] ";
// Daemon và Claude Code ghi lỗi của lượt thành assistant_message.
const errorRow = /^(?:\[System Error\]|API Error\b|You['’]ve hit your\b)/;

type TurnEnd = PluginHookPayload<"agent.turn.after">;
type HookAgent = TurnEnd["agent"];
type Timer = (delayMs: number, callback: () => void) => () => void;

type Dependencies = {
  dataDir: string;
  settings: Pick<Settings, "autoResumeEnabled" | "saveAutoResumeEnabled">;
  // Agent không tự chạy tiếp dù không có agent cha, như WorkFlow Maker.
  isExcluded?: (metadata: Record<string, unknown>) => boolean;
  schedules?: Schedules;
  now?: () => number;
  setTimer?: Timer;
  directoryExists?: (path: string) => Promise<boolean>;
};

const iso = (time: number) => new Date(time).toISOString();
const limitDelay = (attempts: number) => Math.min(firstLimitDelay * 2 ** attempts, longestLimitDelay);

const unrefTimer: Timer = (delayMs, callback) => {
  const timer = setTimeout(callback, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

// ID tin cố định theo vòng: daemon bỏ qua tin đã nhận hoặc đang xếp hàng với cùng ID và cùng nội dung.
export function resumeMessageId({ id, round }: Pick<Wait, "id" | "round">) {
  const hex = createHash("sha256").update(`${id}:${round}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Chỉ phụ thuộc kind, vì gửi lại phải đúng từng chữ mới được coi là cùng một tin.
export function resumeText(kind: Wait["kind"]) {
  const reason = kind === "limit"
    ? "Lượt trước của bạn dừng vì hết giới hạn sử dụng; giờ có thể chạy tiếp."
    : "Lượt trước của bạn dừng vì API hoặc mạng lỗi tạm thời; đây là lần thử lại.";
  return `${prefix}${reason}

Làm tiếp việc dở từ chỗ đã dừng. Kiểm tra trạng thái hiện tại trước: một phần có thể đã xong, và tệp, Worker hoặc việc nền có thể đã đổi trong lúc chờ.

- Worker con dừng vì cùng lý do: nhắn nó làm tiếp bằng send_agent_prompt, đừng tạo Worker mới cho cùng việc.
- Workflow run bị dừng: chạy lại run_workflow với resumeFromRunId là run đó và giữ nguyên args.
- Tin cuối của người dùng chưa có câu trả lời: trả lời tin đó.
- Không còn việc gì: nói một câu là xong.`;
}

const isBusy = (agent: PaseoAgent) =>
  agent.status === "running" || agent.status === "initializing" || Boolean(agent.activeTurn) || Boolean(agent.pendingPermissions?.length);

type TimelineEntry = { item: AgentTimelineItem; timestamp: string };

// Nội dung cũng được xét vì lịch sử đọc lại từ provider có thể mang ID khác; nhầm ở đây là nhắn lặp lại.
function isOwnMessage({ item, timestamp }: TimelineEntry, wait: Wait) {
  if (item.type !== "user_message") return false;
  const id = resumeMessageId(wait);
  if (item.messageId === id || item.clientMessageId === id) return true;
  return wait.sentAt !== null && Date.parse(timestamp) >= Date.parse(wait.sentAt) && item.text.trim() === resumeText(wait.kind);
}

const isFromPerson = (item: AgentTimelineItem) => item.type === "user_message" && !item.text.startsWith(prefix);

// Câu trả lời thật hoặc tool call. Heartbeat, tin của Worker và thông báo agent hiện thành tool_call với callId
// `paseo-…` nhưng là đầu vào của lượt.
function isProgress(item: AgentTimelineItem, error: string) {
  if (item.type === "tool_call") return !item.callId.startsWith("paseo-");
  if (item.type !== "assistant_message") return false;
  const text = item.text.trim();
  return Boolean(text) && !errorRow.test(text) && !error.includes(text);
}

// Cửa sổ chung của gói (5 giờ, tuần, hoặc độ dài Codex báo). Cửa sổ riêng model có ID như `weekly_model_fable` hoặc
// `<model>:weekly` và không được chặn agent dùng model khác.
const isSharedWindow = (id: string) => /^(?:five_hour|weekly|\d+s)$/.test(id);

// Tự nhắn Main hoặc Bot làm tiếp sau khi lượt dừng vì hết giới hạn sử dụng hoặc API lỗi tạm thời.
//
// Mọi thay đổi chạy lần lượt trong một hàng đợi, nên mỗi bước thấy đúng kết quả của bước trước. Bộ nhớ quyết định,
// tệp chỉ để sống qua khởi động lại.
export function createAutoResume(deps: Dependencies) {
  const { settings } = deps;
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? unrefTimer;
  const schedules = deps.schedules ?? createCliSchedules();
  const directoryExists = deps.directoryExists ?? ((path) => stat(path).then((entry) => entry.isDirectory(), () => false));
  const store = createWaitStore(deps.dataDir);
  const waits = new Map<string, Wait>();
  // Không xét lại bản ghi trước thời điểm này.
  const notBefore = new Map<string, number>();
  // Bản ghi đọc từ đĩa: có thể đã có lượt khác chạy xong trong lúc plugin tắt.
  const unwatched = new Set<string>();
  let api: PaseoApi | undefined;
  let nextSendAt = 0;
  let cancelTimer: (() => void) | undefined;
  let closed = false;

  const loaded = store.load().then((saved) => {
    for (const wait of saved) {
      waits.set(wait.agentId, wait);
      unwatched.add(wait.agentId);
    }
  }).catch((error) => console.error("[UtraCode] Không đọc được danh sách agent chờ chạy tiếp.", error));
  let queue: Promise<unknown> = loaded;

  function run<T>(action: () => Promise<T>): Promise<T> {
    const result = queue.then(action);
    queue = result.catch(() => {}).then(arm);
    return result;
  }

  // Việc từ hook và timer: không ai chờ kết quả.
  function runInBackground(action: () => Promise<void>) {
    void run(async () => {
      if (!closed) await action();
    }).catch((error) => {
      if (!closed) console.error("[UtraCode] Lỗi khi xử lý tự chạy tiếp.", error);
    });
  }

  const dueAt = (wait: Wait) => Math.max(
    notBefore.get(wait.agentId) ?? 0,
    wait.phase === "waiting" ? Math.max(Date.parse(wait.resumeAt), nextSendAt) : 0,
  );

  function arm() {
    cancelTimer?.();
    cancelTimer = undefined;
    // Chưa có PaseoApi thì chờ hook hoặc RPC đầu tiên.
    if (closed || !api || !waits.size) return;
    const next = Math.min(...[...waits.values()].map(dueAt)) - now();
    cancelTimer = setTimer(Math.min(Math.max(next, 0), clockCheck), () => runInBackground(tick));
  }

  // Sau close(), bản plugin mới giữ tệp.
  // Lần ghi đang dở: close() chờ nó để plugin dừng không làm mất bản ghi vừa thêm.
  let writing: Promise<void> = Promise.resolve();
  const save = async () => {
    if (closed) return;
    const written = store.save([...waits.values()]);
    writing = writing.then(() => written).catch(() => {});
    await written;
  };

  async function put(wait: Wait) {
    waits.set(wait.agentId, wait);
    notBefore.delete(wait.agentId);
    await save();
  }

  async function withdraw(wait: Wait) {
    if (wait.phase !== "sent" || wait.rerun) return;
    // Tin đã tới provider thì không rút được nữa.
    await api?.agents.ref(wait.agentId).queue.withdraw(resumeMessageId(wait)).catch(() => {});
  }

  async function end(wait: Wait, reason: string) {
    waits.delete(wait.agentId);
    notBefore.delete(wait.agentId);
    unwatched.delete(wait.agentId);
    console.info(`[UtraCode] Hết chờ chạy tiếp agent ${wait.agentId}: ${reason}.`);
    await save();
    await withdraw(wait);
  }

  // Lượt tiếp tục đã xong hẳn: trả agent của schedule về trạng thái archive như daemon đã để.
  async function finish(wait: Wait, reason: string, turnId: string | null) {
    await end(wait, reason);
    if (wait.phase !== "sent" || !wait.unarchived || closed) return;
    const snapshot = await snapshotOf(wait.agentId);
    const newerTurn = snapshot?.activeTurn && snapshot.activeTurn.turnId !== turnId;
    if (snapshot && !snapshot.archivedAt && !newerTurn) await api!.agents.ref(wait.agentId).archive();
  }

  async function snapshotOf(agentId: string) {
    try {
      return (await api!.agents.ref(agentId).refresh())?.agent ?? null;
    } catch (error) {
      if (/agent not found/i.test(String(error))) return null;
      throw error;
    }
  }

  async function readTurn(agentId: string, turnId: string | null, error: string, wait?: Wait) {
    if (!turnId) return;
    // Dòng lỗi cuối lượt không có turnId, nên đọc nhiều hơn một mục để chắc chắn tới được lượt đó.
    const tail = await api!.agents.ref(agentId).timeline
      .refetch({ direction: "tail", limit: 50, wholeTurns: true }).catch(() => undefined);
    const entries = (tail?.entries ?? []).filter((entry) => entry.turnId === turnId);
    if (!entries.length) return;
    return {
      worked: entries.some(({ item }) => isProgress(item, error)),
      own: Boolean(wait && entries.some((entry) => isOwnMessage(entry, wait))),
      fromPerson: entries.some(({ item }) => isFromPerson(item)),
    };
  }

  // Giờ mở lại của cửa sổ chung đang cạn, hoặc null khi không có cửa sổ nào chặn.
  async function blockedUntil(provider: string) {
    const usage = await api!.providers.listUsage().catch(() => undefined);
    const accounts = (usage?.providers ?? []).filter((entry) => entry.providerId === provider && entry.status === "available");
    const resets = accounts.map(({ windows }) => Math.max(0, ...windows
      .filter(({ id, usedPct, remainingPct }) => isSharedWindow(id) && ((usedPct ?? 0) >= 100 || (remainingPct ?? 100) <= 0))
      .map(({ resetsAt }) => Date.parse(resetsAt ?? ""))
      .filter((time) => time > now())));
    const earliest = resets.length ? Math.min(...resets) : 0;
    return earliest ? iso(earliest) : null;
  }

  function resumeTime(kind: Wait["kind"], resetsAt: string | null, attempts: number) {
    if (kind === "transient") return iso(now() + (transientDelays[attempts] ?? longestTransientDelay));
    if (!resetsAt) return iso(now() + limitDelay(attempts));
    const reset = Date.parse(resetsAt) + resetMargin;
    if (Date.parse(resetsAt) > now() + distantReset) return iso(reset);
    return iso(Math.max(reset, now() + (attempts ? limitDelay(attempts - 1) : resetMargin)));
  }

  const isDaemonArchive = (wait: Wait, archivedAt: string) =>
    Boolean(wait.scheduleId) && !wait.unarchived && Date.parse(archivedAt) - Date.parse(wait.failedAt) < daemonArchiveWindow;

  // Main và Bot. Worker và agent con để agent cha quyết định.
  const isEligible = (agent: HookAgent) =>
    Boolean(agent.workspaceId) && !agent.background && !agent.parentAgentId
    && agent.metadata?.[workerDepthKey] === undefined && !deps.isExcluded?.(agent.metadata ?? {});

  const siblingOf = (agentId: string, scheduleId: string | null | undefined) =>
    scheduleId ? [...waits.values()].find((wait) => wait.scheduleId === scheduleId && wait.agentId !== agentId) : undefined;

  // Một run khác của cùng schedule đã kết thúc mà không cần chờ.
  async function settleSibling(agent: HookAgent, completed: boolean) {
    if (![...waits.values()].some((wait) => wait.scheduleId && wait.agentId !== agent.id)) return;
    const sibling = siblingOf(agent.id, (await snapshotOf(agent.id))?.labels?.[scheduleLabel]);
    if (!sibling) return;
    const rerunning = sibling.rerun && sibling.phase === "sent";
    if (rerunning || (completed && sibling.phase === "waiting" && !sibling.worked)) await end(sibling, "schedule đã chạy run khác");
  }

  async function turnFailed(agent: HookAgent, turnId: string | null, error: { message: string; code?: string }) {
    const current = waits.get(agent.id);
    const failure = classifyFailure(error, now());
    if (!failure || !isEligible(agent) || !await settings.autoResumeEnabled()) {
      if (current) await finish(current, "lượt lỗi vì lý do không tự xử lý được", turnId);
      else await settleSibling(agent, false);
      return;
    }
    // Không đọc được snapshot thì vẫn chờ như agent thường; chỉ mất thông tin schedule.
    const snapshot = await snapshotOf(agent.id).catch(() => undefined);
    if (snapshot === null) {
      if (current) await end(current, "agent không còn");
      return;
    }
    const scheduleId = current?.scheduleId ?? snapshot?.labels?.[scheduleLabel] ?? null;
    if (snapshot?.archivedAt && !scheduleId) {
      if (current) await end(current, "agent đã được archive");
      return;
    }
    const worked = (await readTurn(agent.id, turnId, error.message))?.worked ?? false;
    const sibling = current ? undefined : siblingOf(agent.id, scheduleId);
    if (sibling) {
      // Run nào cũng cùng một prompt: chỉ giữ một, ưu tiên run đang làm dở, rồi tới run mới nhất.
      const continuing = sibling.phase === "sent" && !sibling.rerun;
      if (continuing || (sibling.worked && !worked)) return;
      waits.delete(sibling.agentId);
    }
    await waitAgain({ agent, scheduleId, failure, error: error.message, worked, current, previous: current ?? sibling });
  }

  async function waitAgain({ agent, scheduleId, failure, error, worked, current, previous }: {
    agent: HookAgent; scheduleId: string | null; failure: TurnFailure; error: string; worked: boolean; current?: Wait; previous?: Wait;
  }) {
    const brief = failure.kind === "transient" && previous?.kind === "transient" && previous.phase === "sent"
      && now() - Date.parse(previous.sentAt ?? "") < steadyTurn;
    const attempts = worked && !brief ? 0 : (previous?.attempts ?? 0) + (previous?.phase === "sent" ? 1 : 0);
    const resetsAt = failure.kind === "limit" ? failure.resetsAt ?? await blockedUntil(agent.provider) : null;
    if (current?.phase === "waiting") {
      // Heartbeat, tin Worker hoặc người dùng lại gặp cùng lỗi trong lúc chờ: không đẩy giờ tiếp tục ra xa.
      const newReset = failure.kind === "limit" && (current.kind !== "limit" || (resetsAt !== null && resetsAt !== current.resetsAt));
      if (!newReset) {
        await put({ ...current, attempts, worked: current.worked || worked });
        return;
      }
    }
    const wait: Wait = {
      id: current?.id ?? randomUUID(),
      agentId: agent.id,
      title: agent.title ?? current?.title ?? "",
      cwd: agent.cwd,
      scheduleId,
      kind: failure.kind,
      error: redactSecrets(error).slice(0, 300),
      failedAt: iso(now()),
      resetsAt,
      resumeAt: resumeTime(failure.kind, resetsAt, attempts),
      phase: "waiting",
      sentAt: null,
      round: (current?.round ?? -1) + 1,
      attempts,
      worked: Boolean(current?.worked) || worked,
      unarchived: current?.unarchived ?? false,
      rerun: false,
    };
    // Tin của vòng trước có thể còn xếp hàng nếu lượt vừa lỗi là lượt khác.
    if (current) await withdraw(current);
    if (attempts >= maxAttempts) {
      // Run mới của một schedule chưa có bản ghi riêng; bản của run trước đã bỏ ở trên.
      if (current) return finish(current, gaveUp, null);
      console.info(`[UtraCode] Hết chờ chạy tiếp agent ${agent.id}: ${gaveUp}.`);
      return save();
    }
    await put(wait);
    console.info(`[UtraCode] Agent ${agent.id} dừng (${wait.kind}), sẽ chạy tiếp lúc ${wait.resumeAt}.`);
  }

  async function turnCompleted(agent: HookAgent, turnId: string | null) {
    const wait = waits.get(agent.id);
    if (!wait) return settleSibling(agent, true);
    const turn = await readTurn(agent.id, turnId, "", wait);
    // Heartbeat hoặc tin Worker chạy được ngay trước giờ tiếp tục chỉ trả lời chính nó, việc dở vẫn còn.
    if (turn && !turn.own && !turn.fromPerson) return;
    await finish(wait, "một lượt đã hoàn thành", turnId);
  }

  async function tick() {
    if (!await settings.autoResumeEnabled()) return clear();
    const due = [...waits.values()].filter((wait) => dueAt(wait) <= now());
    for (const wait of due.filter(({ phase }) => phase === "sent")) await attempt(wait, checkSent);
    const ready = due.filter(({ phase }) => phase === "waiting").sort((a, b) => Date.parse(a.resumeAt) - Date.parse(b.resumeAt));
    for (const wait of ready) {
      if (closed) return;
      if (waits.get(wait.agentId) !== wait || !await attempt(wait, resume)) continue;
      // Mỗi lần một agent, để nhiều agent cùng đến hạn không dồn vào một lúc.
      nextSendAt = now() + stagger;
      return;
    }
  }

  async function attempt(wait: Wait, action: (wait: Wait) => Promise<boolean | void>) {
    // Agent bận hoặc daemon lỗi thì xét lại sau một phút.
    notBefore.set(wait.agentId, now() + clockCheck);
    try {
      return Boolean(await action(wait));
    } catch (error) {
      if (!closed) console.error(`[UtraCode] Chưa chạy tiếp được agent ${wait.agentId}, sẽ thử lại.`, error);
      return false;
    } finally {
      if (!waits.has(wait.agentId)) notBefore.delete(wait.agentId);
    }
  }

  // true khi đã gửi.
  async function resume(wait: Wait): Promise<boolean> {
    const snapshot = await snapshotOf(wait.agentId);
    if (!snapshot || (snapshot.archivedAt && !isDaemonArchive(wait, snapshot.archivedAt))) {
      await end(wait, "agent đã được archive hoặc xoá");
      return false;
    }
    if (isBusy(snapshot)) return false;
    if (unwatched.has(wait.agentId)) {
      const replied = snapshot.status !== "error" && await answeredPersonSince(wait);
      unwatched.delete(wait.agentId);
      if (replied) {
        await end(wait, "một lượt đã hoàn thành lúc plugin tắt");
        return false;
      }
    }
    // Người dùng có thể đã đổi provider của agent trong lúc chờ.
    const until = wait.kind === "limit" ? await blockedUntil(snapshot.provider) : null;
    if (until) {
      await put({ ...wait, resetsAt: until, resumeAt: iso(Date.parse(until) + resetMargin) });
      return false;
    }
    if (snapshot.archivedAt && !await directoryExists(wait.cwd)) return rerunSchedule(wait);
    const sent: Wait = { ...wait, phase: "sent", sentAt: iso(now()), unarchived: wait.unarchived || Boolean(snapshot.archivedAt) };
    // Lưu trước khi gửi: khởi động lại giữa hai bước sẽ gửi lại cùng ID.
    await put(sent);
    notBefore.set(wait.agentId, now() + clockCheck);
    await send(sent);
    return true;
  }

  async function send(wait: Wait) {
    if (closed) return;
    await api!.agents.ref(wait.agentId).send(resumeText(wait.kind), { messageId: resumeMessageId(wait), activeTurnBehavior: "queue" });
  }

  async function answeredPersonSince(wait: Wait) {
    const tail = await api!.agents.ref(wait.agentId).timeline.refetch({ direction: "tail", limit: 50, wholeTurns: true });
    const later = tail.entries.filter(({ turnId, timestamp }) => turnId && Date.parse(timestamp) > Date.parse(wait.failedAt));
    const turns = new Set(later.filter(({ item }) => isFromPerson(item)).map(({ turnId }) => turnId));
    return later.some(({ item, turnId }) => turns.has(turnId) && isProgress(item, wait.error));
  }

  // Worktree của run đã bị xoá nên không gửi vào agent cũ được.
  async function rerunSchedule(wait: Wait) {
    const scheduleId = wait.scheduleId!;
    const schedule = await schedules.inspect(scheduleId);
    if (schedule?.status !== "active") {
      await end(wait, `thư mục ${wait.cwd} không còn và schedule ${scheduleId} không còn chạy`);
      return false;
    }
    const sent: Wait = { ...wait, rerun: true, phase: "sent", sentAt: iso(now()) };
    await put(sent);
    if (closed) return false;
    try {
      await schedules.runOnce(scheduleId);
    } catch (error) {
      console.error(`[UtraCode] Chưa chạy lại được schedule ${scheduleId}.`, error);
      await retryUndelivered({ ...sent, rerun: false });
      return true;
    }
    // Agent của run mới tự có bản ghi nếu lại dừng; bản này giữ số lần đã thử tới lúc đó.
    notBefore.set(wait.agentId, now() + rerunLifetime);
    return true;
  }

  async function retryUndelivered(wait: Wait) {
    const attempts = wait.attempts + 1;
    if (attempts >= maxAttempts) return finish(wait, gaveUp, null);
    await put({ ...wait, phase: "waiting", sentAt: null, round: wait.round + 1, attempts, resumeAt: resumeTime("transient", null, attempts) });
  }

  // Đối chiếu bản ghi đã gửi với daemon: sau khi plugin khởi động lại, hoặc khi hook không tới.
  async function checkSent(wait: Wait) {
    const sentAt = Date.parse(wait.sentAt ?? wait.resumeAt);
    if (wait.rerun) {
      const schedule = now() - sentAt < rerunLifetime ? await schedules.inspect(wait.scheduleId!) : null;
      if (!schedule) return end(wait, "schedule đã được chạy lại");
      if (schedule.runs.some((entry) => Date.parse(entry.startedAt) >= sentAt)) {
        notBefore.set(wait.agentId, sentAt + rerunLifetime);
        return;
      }
      return put({ ...wait, rerun: false, phase: "waiting", sentAt: null });
    }
    const snapshot = await snapshotOf(wait.agentId);
    if (!snapshot || (snapshot.archivedAt && Date.parse(snapshot.archivedAt) > sentAt)) return end(wait, "agent đã được archive hoặc xoá");
    if (isBusy(snapshot)) return;
    const tail = await api!.agents.ref(wait.agentId).timeline.refetch({ direction: "tail", limit: 100, wholeTurns: true });
    // Tin bị từ chối lúc bắt đầu lượt cũng nằm trong timeline, nhưng không thuộc lượt nào.
    const received = tail.entries.find((entry) => entry.turnId && isOwnMessage(entry, wait));
    if (received) {
      if (snapshot.status !== "error") return finish(wait, "lượt tiếp tục đã xong", received.turnId ?? null);
      return turnFailed(hookAgent(snapshot), received.turnId ?? null, { message: snapshot.lastError ?? "" });
    }
    if (now() - sentAt < stuckAfter) return send(wait);
    await withdraw(wait);
    await retryUndelivered(wait);
  }

  const hookAgent = (agent: PaseoAgent): HookAgent => ({
    id: agent.id, workspaceId: agent.workspaceId ?? null, parentAgentId: agent.labels?.[parentLabel] ?? null, provider: agent.provider,
    cwd: agent.cwd, title: agent.title, background: agent.background === true, metadata: agent.metadata ?? {},
  });

  async function clear() {
    for (const wait of [...waits.values()]) await end(wait, "tự chạy tiếp đã tắt");
  }

  return {
    // contribute() không có PaseoApi; mỗi hook và RPC đưa vào bản mới nhất.
    wake(paseo: PaseoApi | undefined) {
      if (!paseo || closed || api === paseo) return;
      const first = !api;
      api = paseo;
      if (first) runInBackground(async () => {});
    },
    turnEnded({ agent, turnId, outcome }: TurnEnd) {
      if (!agent || !outcome) return;
      runInBackground(async () => {
        if (outcome.kind === "failed") return turnFailed(agent, turnId, outcome.error);
        if (outcome.kind === "completed") return turnCompleted(agent, turnId);
        const wait = waits.get(agent.id);
        if (wait) await end(wait, "lượt bị dừng");
        else await settleSibling(agent, false);
      });
    },
    archived({ agent, archivedAt }: PluginHookPayload<"agent.archive.after">) {
      runInBackground(async () => {
        const wait = waits.get(agent.id);
        if (wait && !wait.rerun && !isDaemonArchive(wait, archivedAt)) await end(wait, "agent đã được archive");
      });
    },
    // Không xếp hàng: Settings không phải chờ một lần gửi đang dở.
    status: async () => ({
      enabled: await loaded.then(settings.autoResumeEnabled),
      waits: [...waits.values()]
        .sort((a, b) => Date.parse(a.resumeAt) - Date.parse(b.resumeAt))
        .map(({ id, agentId, title, kind, error, resumeAt, phase }): AutoResumeWait => ({ id, agentId, title, kind, error, resumeAt, phase })),
    }),
    setEnabled: (enabled: boolean) => run(async () => {
      await settings.saveAutoResumeEnabled(enabled);
      if (!enabled) await clear();
    }),
    cancel: (id: string) => run(async () => {
      const wait = [...waits.values()].find((entry) => entry.id === id);
      if (wait) await end(wait, "người dùng bỏ chờ");
      return Boolean(wait);
    }),
    // Chờ các việc đang xếp hàng.
    settled: () => run(async () => {}),
    // Trả về khi các lần ghi tệp đã bắt đầu xong; không chờ việc khác đang xếp hàng (gọi daemon, CLI).
    close() {
      closed = true;
      cancelTimer?.();
      cancelTimer = undefined;
      return writing;
    },
  };
}

export type AutoResume = ReturnType<typeof createAutoResume>;
