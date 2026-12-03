import { parse, stringify } from "yaml";
import { z } from "zod";
import { agentMode, agentModelDefaults, librarySlug, validateModelProvider, type AgentDefinition } from "../../shared/library.ts";

// Đọc AGENT.md theo cùng quy tắc với scripts/sync-agents.mjs để repo, host và bản đi kèm dùng chung định dạng.
export const frontmatterPattern = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

const toolName = z.string().trim().min(1);
const toolList = z.union([
  z.array(toolName),
  z.string().transform((value) => value.split(",")).pipe(z.array(toolName)),
]).optional();
const workerMetadata = z.strictObject({
  name: z.string().regex(librarySlug, "Phải là slug viết thường."),
  displayName: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1),
  tools: toolList,
  disallowedTools: toolList,
});
const metadataSchema = workerMetadata.extend({ mode: agentMode, ...agentModelDefaults }).superRefine(validateModelProvider);

export class MissingFrontmatterError extends Error {}

export function parseFrontmatter(source: string) {
  const parts = source.match(frontmatterPattern);
  if (!parts) throw new MissingFrontmatterError("Tệp cần mở đầu bằng YAML metadata giữa hai dòng ---.");
  try {
    return { metadata: parse(parts[1]) as unknown, body: parts[2] };
  } catch (error) {
    throw new Error(`YAML metadata không hợp lệ. ${(error as Error).message}`);
  }
}

function readDefinition<T extends z.ZodType>(schema: T, source: string) {
  const { metadata, body } = parseFrontmatter(source);
  if (!body.trim()) throw new Error("AGENT.md cần có nội dung hướng dẫn sau YAML metadata.");
  const result = schema.safeParse(metadata);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return { metadata: result.data, body: body.trim() };
}

// Worker mặc định vẫn ghép câu nhắc lúc parse. Agent chuyên trách ghép lúc launch (shared/profiles.ts).
function withToolInstructions(body: string, instructions: string[]) {
  return instructions.length ? body + "\n\n## Giới hạn công cụ\n\n" + instructions.join("\n") : body;
}

export function parseWorkerFile(source: string) {
  const { metadata: { name, displayName, description, tools, disallowedTools }, body } =
    readDefinition(workerMetadata, source);
  const instructions = [];
  if (tools?.length) instructions.push(`- Chỉ dùng công cụ tương ứng với: ${tools.join(", ")}.`);
  if (disallowedTools?.length) instructions.push(`- Không dùng công cụ tương ứng với: ${disallowedTools.join(", ")}.`);
  return {
    profile: { id: "worker", name: displayName ?? name, notes: description, systemPrompt: withToolInstructions(body, instructions) },
    body,
  };
}

export function parseAgentFile(id: string, source: string, extraPrompt = ""): AgentDefinition {
  const { metadata: { name, displayName, description, mode, tools, disallowedTools, ...defaults }, body } =
    readDefinition(metadataSchema, source);
  return {
    id,
    name: displayName ?? name,
    notes: description,
    mode,
    ...defaults,
    tools: tools ?? [],
    disallowedTools: disallowedTools ?? [],
    systemPrompt: body + extraPrompt,
  };
}

export function serializeAgentFile({ id, name, notes, mode, provider, model, effort, tools, disallowedTools, systemPrompt }: AgentDefinition) {
  const metadata = stringify({
    name: id, displayName: name, description: notes, ...(tools?.length ? { tools } : {}), disallowedTools, mode, provider, model, effort,
  });
  return `---\n${metadata}---\n\n${systemPrompt.trim()}\n`;
}
