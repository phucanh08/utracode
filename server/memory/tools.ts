import type { PaseoApi } from "@getpaseo/client";
import { defineAgentTool, type AgentToolDefinition, type PluginHookAgent } from "@getpaseo/plugin/server";
import { z } from "zod";
import { describeTopics, memoryToolNames } from "./prompt.ts";
import {
  MemoryError, deleteTopic, memoryIndexFile, parseTopic, readMemoryFile, readMemorySnapshot, writeMemoryNotes, writeTopic,
  type MemoryLocation,
} from "./store.ts";

// Vị trí memory của agent gọi tool; null khi agent không thuộc project nào hoặc memory đang tắt.
export type ResolveMemoryLocation = (agent: Pick<PluginHookAgent, "workspaceId" | "metadata" | "parentAgentId">, paseo: PaseoApi) => Promise<MemoryLocation | null>;

const metadataHeader = /^﻿?---[ \t]*\r?\n/;

// Header viết sẵn trong content được nhận khi agent không truyền name/description riêng.
function topicInput(input: { file: string; content: string; name?: string; description?: string; metadata?: Record<string, unknown> }) {
  const hasFields = input.name !== undefined || input.description !== undefined || input.metadata !== undefined;
  if (metadataHeader.test(input.content)) {
    if (hasFields) throw new MemoryError("Truyền metadata qua name/description/metadata hoặc header --- trong content, không cả hai.");
    const parsed = parseTopic(input.content);
    if (parsed.status === "invalid") throw new MemoryError(`Header trong content không hợp lệ: ${parsed.problem}.`);
    return { meta: parsed.meta, body: parsed.body };
  }
  return { meta: { name: input.name, description: input.description, ...(input.metadata ? { metadata: input.metadata } : {}) }, body: input.content };
}

export function defineMemoryTools(resolve: ResolveMemoryLocation): AgentToolDefinition[] {
  async function run<T>(agent: PluginHookAgent, paseo: PaseoApi, action: (location: MemoryLocation) => Promise<T>) {
    const location = await resolve(agent, paseo);
    if (!location) throw new MemoryError("Agent này không có memory (không thuộc project nào hoặc memory đang tắt).");
    return action(location);
  }
  const failure = (error: unknown) => ({ isError: true, text: error instanceof MemoryError ? error.message : `Lỗi memory: ${(error as Error)?.message ?? error}` });

  return [
    defineAgentTool({
      name: memoryToolNames.list,
      description: `Trả phần ghi chú của ${memoryIndexFile} và header (name, description, metadata) của mọi topic, không có thân. Dùng để chọn topic cần đọc.`,
      input: z.object({}),
      async execute(_, { agent, paseo }) {
        try {
          const { notes, topics } = await run(agent, paseo, readMemorySnapshot);
          return {
            text: [
              `## ${memoryIndexFile}`, notes?.content.trim() || "(chưa có ghi chú)",
              "## Topic", topics.length ? describeTopics(topics) : "(chưa có topic)",
            ].join("\n\n"),
          };
        } catch (error) {
          return failure(error);
        }
      },
    }),
    defineAgentTool({
      name: memoryToolNames.read,
      description: "Đọc trọn một tệp memory (header và thân). Chỉ đọc topic có description liên quan tới việc đang làm.",
      input: z.object({ file: z.string().trim().min(1).describe(`Tên tệp, ví dụ decisions.md hoặc ${memoryIndexFile}.`) }),
      async execute({ file }, { agent, paseo }) {
        try {
          return { text: await run(agent, paseo, (location) => readMemoryFile(location, file)) };
        } catch (error) {
          return failure(error);
        }
      },
    }),
    defineAgentTool({
      name: memoryToolNames.write,
      description: `Tạo hoặc thay một tệp memory. Với ${memoryIndexFile} chỉ truyền content (phần ghi chú ngắn; plugin tự sinh danh sách topic). Với topic truyền name, description một dòng, metadata tuỳ chọn; content là thân.`,
      input: z.object({
        file: z.string().trim().min(1).describe("Tên tệp Markdown phẳng, ví dụ decisions.md."),
        content: z.string().describe("Thân topic, hoặc phần ghi chú của MEMORY.md."),
        name: z.string().optional().describe("Topic: tiêu đề ngắn."),
        description: z.string().optional().describe("Topic: một dòng mô tả đủ cụ thể để biết khi nào cần đọc."),
        metadata: z.record(z.string(), z.unknown()).optional().describe("Topic: tuỳ chọn, ví dụ { type: \"decision\" }."),
      }),
      async execute(input, { agent, paseo }) {
        try {
          if (input.file === memoryIndexFile) {
            if (input.name !== undefined || input.description !== undefined || input.metadata !== undefined) {
              throw new MemoryError(`${memoryIndexFile} chỉ nhận content, không có name, description, metadata.`);
            }
            await run(agent, paseo, (location) => writeMemoryNotes(location, input.content));
            return { text: `Đã lưu ghi chú ${memoryIndexFile}.` };
          }
          const meta = await run(agent, paseo, (location) => writeTopic(location, input.file, topicInput(input)));
          return { text: `Đã lưu ${input.file} (${meta.name}); mục lục đã cập nhật.` };
        } catch (error) {
          return failure(error);
        }
      },
    }),
    defineAgentTool({
      name: memoryToolNames.remove,
      description: `Xoá một topic khỏi memory; plugin tự bỏ dòng của nó trong ${memoryIndexFile}. ${memoryIndexFile} không xoá được.`,
      input: z.object({ file: z.string().trim().min(1).describe("Tên tệp topic.") }),
      async execute({ file }, { agent, paseo }) {
        try {
          await run(agent, paseo, (location) => deleteTopic(location, file));
          return { text: `Đã xoá ${file}.` };
        } catch (error) {
          return failure(error);
        }
      },
    }),
  ];
}
