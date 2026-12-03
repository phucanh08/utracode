"use strict";

const vm = require("node:vm");
const maxMessageBytes = 128 * 1024;

function send(message) {
  if (process.connected) process.send(message, () => {});
}

function fail(error) {
  const stack = error instanceof Error ? error.stack : String(error);
  send({ op: "error", error: (stack ?? String(error)).split("\n").slice(0, 6).join("\n").slice(0, 1600) });
}

// The bridge accepts a primitive and returns a primitive. No host objects,
// exceptions, promises or callbacks are visible to workflow code.
function bridge(json) {
  try {
    if (typeof json !== "string" || Buffer.byteLength(json) > maxMessageBytes || !process.connected) return false;
    send(JSON.parse(json));
    return true;
  } catch {
    return false;
  }
}

function installApi() {
  const post = globalThis.__bridge;
  const args = JSON.parse(globalThis.__args);
  delete globalThis.__bridge;
  delete globalThis.__args;

  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const safeSend = (message) => post(stringify(message));
  let nextId = 0;
  let spent = 0;
  let maxTokens = 0;
  let warned = false;
  let logCount = 0;
  const pending = new Map();
  const note = (op, value, limit) => {
    if (logCount++ < 64) safeSend({ op, text: String(value).slice(0, limit) });
  };
  const log = (msg) => note("log", msg, 500);
  const phase = (title) => note("phase", title, 120);
  const agent = async (prompt, opts = {}) => {
    if (pending.size >= 50) {
      if (!warned) log("Đã đạt giới hạn 50 yêu cầu agent đang chờ.");
      warned = true;
      return null;
    }
    const id = ++nextId;
    try {
      if (!safeSend({ op: "agent", id, prompt, opts })) {
        log("Đầu vào agent vượt giới hạn IPC.");
        return null;
      }
      return await new Promise((resolve) => pending.set(id, resolve));
    } catch {
      log("Đầu vào agent phải tuần tự hóa được thành JSON.");
      return null;
    }
  };
  const parallel = (thunks) => Promise.all(thunks.map(async (thunk) => {
    try {
      return await thunk();
    } catch {
      return null;
    }
  }));
  const pipeline = (items, ...stages) => Promise.all(items.map(async (item, index) => {
    try {
      let previous = item;
      for (const stage of stages) previous = await stage(previous, item, index);
      return previous;
    } catch {
      return null;
    }
  }));

  const nondeterministic = () => { throw new Error("Workflow cần giá trị xác định. Hãy truyền giá trị qua args."); };
  const OriginalDate = Date;
  const DeterministicDate = new Proxy(OriginalDate, {
    apply: nondeterministic,
    construct(target, params, newTarget) {
      if (!params.length) return nondeterministic();
      return Reflect.construct(target, params, newTarget);
    },
  });
  Object.defineProperty(OriginalDate, "now", { value: nondeterministic });
  Object.defineProperty(OriginalDate.prototype, "constructor", { value: DeterministicDate });
  Object.defineProperty(Math, "random", { value: nondeterministic });

  const complete = async (run) => {
    try {
      const value = (await run()) ?? null;
      const json = stringify(value) ?? "null";
      if (!post('{"op":"done","value":' + json + "}")) {
        safeSend({ op: "done", preview: json.slice(0, 6_000) });
      }
    } catch (error) {
      const stack = typeof error?.stack === "string" ? error.stack : String(error);
      safeSend({ op: "error", error: stack.split("\n").slice(0, 6).join("\n").slice(0, 1600) });
    }
  };

  Object.assign(globalThis, {
    args, agent, parallel, pipeline, phase, log, Date: DeterministicDate,
    budget: Object.freeze({
      spent: () => spent,
      remaining: () => Math.max(0, maxTokens - spent),
    }),
    __complete: complete,
  });
  return (json) => {
    const message = parse(json);
    spent = message.spent;
    maxTokens = message.maxTokens;
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message.value);
    }
  };
}

process.on("disconnect", () => process.exit(0));
process.once("message", ({ source, args, maxTokens }) => {
  try {
    const context = vm.createContext(Object.assign(Object.create(null), {
      __bridge: bridge,
      __args: JSON.stringify(args),
    }), { codeGeneration: { strings: false, wasm: false } });
    const receive = vm.runInContext(`(${installApi.toString()})()`, context);
    receive(JSON.stringify({ spent: 0, maxTokens }));

    process.on("message", (message) => {
      if (message.op === "result") receive(JSON.stringify(message));
    });
    vm.runInContext(
      `__complete((delete globalThis.__complete, async () => { "use strict";\n${source}\n}));`,
      context,
      { filename: "workflow.js", lineOffset: -1 },
    );
  } catch (error) {
    fail(error);
  }
});
