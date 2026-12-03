import { spawn, type ChildProcess } from "node:child_process";
import type { PaseoApi } from "@getpaseo/client";
import { notifyAgent } from "../notify.ts";
import { createAgentPool } from "./agents.ts";
import { sandboxChildSource } from "./assets.generated.ts";
import type { WorkflowScript } from "./source.ts";

export const defaultMaxTokens = 2_000_000;
export const runTimeoutMs = 30 * 60_000;
export const sandboxFlags = ["--permission", "--max-old-space-size=64"];
const maxLogs = 16;
const maxResultLength = 6_000;

export type RunOptions = {
  paseo: PaseoApi;
  callerId: string;
  permissionParentId?: string | null;
  workspaceId: string;
  runId: string;
  workflow: WorkflowScript;
  args?: unknown;
  maxTokens?: number;
  signal: AbortSignal;
  timeoutMs?: number;
};

type Outcome = { value: unknown } | { preview: string } | { error: string };

function clip(text: string, limit: number) {
  return text.length <= limit ? text : `${text.slice(0, limit)}… (đã cắt bớt)`;
}

function executeSandbox(
  options: RunOptions,
  signal: AbortSignal,
  getStopMessage: () => string,
  agent: (request: unknown) => Promise<string | object | null>,
  spent: () => number,
  log: (text: string) => void,
): Promise<Outcome> {
  return new Promise((resolve) => {
    let child: ChildProcess | undefined;
    let finished = false;
    const finish = (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      child?.kill("SIGKILL");
      resolve(outcome);
    };
    const abort = () => finish({ error: getStopMessage() });
    if (signal.aborted) return abort();

    const send = (message: object) => {
      if (finished) return;
      child?.send(message, (error) => {
        if (error) finish({ error: `Lỗi IPC của workflow. ${error.message}` });
      });
    };
    try {
      child = spawn(process.execPath, [...sandboxFlags, "--eval", sandboxChildSource], {
        env: { ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      child.once("error", (error) => finish({ error: `Không chạy được sandbox. ${error.message}` }));
      child.once("exit", (code, exitSignal) => finish({
        error: `Sandbox đã dừng trước khi trả kết quả (mã ${code ?? exitSignal}).`,
      }));
      child.on("message", (message: unknown) => {
        if (finished || !message || typeof message !== "object" || !("op" in message)) return;
        if (message.op === "agent" && "id" in message && Number.isSafeInteger(message.id)) {
          const id = message.id;
          void agent(message).then((value) => send({ op: "result", id, value, spent: spent(), maxTokens: options.maxTokens }));
        } else if (message.op === "done" && "value" in message) {
          finish({ value: message.value });
        } else if (message.op === "done" && "preview" in message && typeof message.preview === "string") {
          finish({ preview: message.preview });
        } else if (message.op === "error" && "error" in message && typeof message.error === "string") {
          finish({ error: clip(message.error, 1600) });
        } else if ((message.op === "log" || message.op === "phase") && "text" in message && typeof message.text === "string") {
          log(message.op === "phase" ? `Giai đoạn ${message.text}` : message.text);
        }
      });
      signal.addEventListener("abort", abort, { once: true });
      send({ op: "start", source: options.workflow.source, args: options.args ?? null, maxTokens: options.maxTokens });
    } catch (error) {
      finish({ error: String(error) });
    }
  });
}

export async function runWorkflow(options: RunOptions) {
  const maxTokens = options.maxTokens ?? defaultMaxTokens;
  const timeoutMs = options.timeoutMs ?? runTimeoutMs;
  const { paseo, callerId, workflow, runId } = options;
  const stop = new AbortController();
  const { signal } = stop;
  let stopMessage = "Plugin đã dừng.";
  const stopForPlugin = () => stop.abort();
  options.signal.addEventListener("abort", stopForPlugin, { once: true });
  if (options.signal.aborted) stopForPlugin();
  const timer = setTimeout(() => {
    stopMessage = "Workflow đã hết thời gian chạy.";
    stop.abort();
  }, timeoutMs);
  const logs = new Set<string>();
  let omittedLogs = false;
  const log = (text: string) => {
    const entry = clip(text, 500);
    if (logs.has(entry)) return;
    if (logs.size >= maxLogs) omittedLogs = true;
    else logs.add(entry);
  };
  const pool = createAgentPool({ ...options, maxTokens, signal, deadline: Date.now() + timeoutMs, log });

  let outcome: Outcome;
  try {
    outcome = await executeSandbox(
      { ...options, maxTokens }, signal, () => stopMessage, pool.request, () => pool.stats().spent, log,
    );
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", stopForPlugin);
    stop.abort();
  }

  const stats = pool.stats();
  if (!options.signal.aborted) {
    const header = `Workflow "${workflow.meta.name}" (run ${runId})`;
    const result = "preview" in outcome
      ? `${outcome.preview}… (đã cắt bớt)`
      : "value" in outcome ? clip(JSON.stringify(outcome.value), maxResultLength) : "";
    const summary = "error" in outcome
      ? `${header} gặp lỗi.\n${outcome.error}`
      : `${header} đã hoàn thành.\nKết quả ${result}`;
    await notifyAgent(paseo, callerId, [
      summary,
      `Đã chạy ${stats.created} agent và dùng ${stats.spent} token.`,
      ...[...logs].map((entry) => `- ${entry}`),
      ...(omittedLogs ? ["- Còn log đã được cắt bớt."] : []),
    ].join("\n"), undefined, runId);
  }
  return { ...outcome, ...stats };
}
