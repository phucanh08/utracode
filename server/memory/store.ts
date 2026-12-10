import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { listContained, readContained, removeContained, writeContained } from "../library/files.ts";

// Định dạng giống `.alp/memory` của Alp để chép qua lại được; chỉ khác thư mục và khối mục lục tự sinh.
export const memoryIndexFile = "MEMORY.md";
export const projectMemorySegments = [".utracode", "memory"] as const;

// Mục lục đi vào prompt của mọi agent nên giới hạn như MEMORY.md của Claude Code.
export const indexLineLimit = 200;
export const indexByteLimit = 25 * 1024;
export const memoryFileByteLimit = 64 * 1024;
export const promptTopicLimit = 60;
// Mục lục phải vừa một tệp 64 KB: mỗi dòng tối đa ~450 byte (name 120 + description 300).
export const maxTopics = 100;
export const metadataByteLimit = 1024;
// Đọc cả thư mục để không bỏ sót MEMORY.md hay topic khi có tệp lạ; vẫn chặn thư mục bất thường.
const maxDirectoryEntries = 5000;
const fileNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const frontmatter = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
const topicsStart = "<!-- utracode:topics — plugin tự sinh từ header các topic, đừng sửa tay -->";
const topicsEnd = "<!-- /utracode:topics -->";

export class MemoryError extends Error {}

// Thư mục memory = root + segments. Mọi đọc/ghi đi qua root để từ chối liên kết tượng trưng dưới root.
export interface MemoryLocation {
  root: string;
  segments: readonly string[];
}

export const memoryDir = (location: MemoryLocation) => join(location.root, ...location.segments);
export const projectMemoryLocation = (rootPath: string): MemoryLocation => ({ root: rootPath, segments: projectMemorySegments });

// YAML cho phép tham chiếu vòng; JSON.stringify ném lỗi thì coi metadata là không hợp lệ thay vì làm hỏng cả danh sách.
function jsonBytes(value: unknown) {
  try {
    return Buffer.byteLength(JSON.stringify(value));
  } catch {
    return Infinity;
  }
}

const singleLine = (max: number) =>
  z.string().trim().min(1).max(max).refine((value) => !/[\r\n]/.test(value), "phải nằm trên một dòng");

export const topicMetaSchema = z.object({
  name: singleLine(120),
  description: singleLine(300),
  metadata: z.record(z.string(), z.unknown()).optional()
    .refine((value) => value === undefined || jsonBytes(value) <= metadataByteLimit, `metadata phải là JSON (không tham chiếu vòng), tối đa ${metadataByteLimit} byte`),
});
export type TopicMeta = z.infer<typeof topicMetaSchema>;

export type TopicEntry =
  | ({ file: string; status: "ok" } & TopicMeta)
  | { file: string; status: "invalid"; problem: string };

export interface MemoryNotes {
  content: string;
  truncated: boolean;
}

export interface MemorySnapshot {
  // Phần ghi chú tự do của MEMORY.md, không gồm khối mục lục tự sinh. null khi chưa có MEMORY.md.
  notes: MemoryNotes | null;
  topics: TopicEntry[];
}

export type TopicDocument =
  | { status: "ok"; meta: TopicMeta; body: string }
  | { status: "invalid"; problem: string; body: string };

// Trên filesystem không phân biệt hoa/thường, memory.md là cùng tệp với MEMORY.md.
export const isIndexName = (file: string) => file.toLowerCase() === memoryIndexFile.toLowerCase();

export function assertMemoryFileName(file: string) {
  if (!fileNamePattern.test(file)) {
    throw new MemoryError(`Tên tệp memory "${file}" không hợp lệ. Dùng tên Markdown phẳng như "decisions.md", không có thư mục.`);
  }
}

const describeIssues = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.join(".") || "metadata"}: ${issue.message}`).join("; ");

export function parseTopic(text: string): TopicDocument {
  const match = frontmatter.exec(text);
  if (!match) return { status: "invalid", problem: "thiếu header --- (name, description, metadata tuỳ chọn)", body: text };
  const [, header = "", body = ""] = match;
  let raw: unknown;
  try {
    raw = parseYaml(header);
  } catch (error) {
    return { status: "invalid", problem: `header không phải YAML hợp lệ: ${String((error as Error).message ?? error).split("\n")[0]}`, body };
  }
  const parsed = topicMetaSchema.safeParse(raw ?? {});
  if (!parsed.success) return { status: "invalid", problem: describeIssues(parsed.error), body };
  return { status: "ok", meta: parsed.data, body };
}

export function formatTopic(meta: TopicMeta, body: string) {
  const header: Record<string, unknown> = { name: meta.name, description: meta.description };
  if (meta.metadata && Object.keys(meta.metadata).length) header.metadata = meta.metadata;
  const trimmed = body.replace(/^\s*\n/, "");
  return `---\n${stringifyYaml(header).trimEnd()}\n---\n\n${trimmed}${trimmed.endsWith("\n") ? "" : "\n"}`;
}

// Tách MEMORY.md thành ghi chú tự do và khối mục lục. Khối do plugin sinh nên bỏ khi đọc lại.
export function splitIndex(text: string) {
  const start = text.indexOf(topicsStart);
  if (start === -1) return text.trimEnd();
  const end = text.indexOf(topicsEnd, start);
  const after = end === -1 ? "" : text.slice(end + topicsEnd.length);
  return `${text.slice(0, start).trimEnd()}${after.trim() ? `\n\n${after.trim()}` : ""}`.trimEnd();
}

export function formatIndex(notes: string, topics: readonly TopicEntry[]) {
  const lines = topics.map((topic) => topic.status === "ok"
    ? `- [${topic.name}](${topic.file}) — ${topic.description}`
    : `- [${topic.file}](${topic.file}) — (header lỗi: ${topic.problem})`);
  const block = [topicsStart, ...(lines.length ? lines : ["(chưa có topic)"]), topicsEnd].join("\n");
  const head = notes.trim();
  return `${head ? `${head}\n\n` : ""}${block}\n`;
}

export function truncateNotes(content: string): MemoryNotes {
  const lines = content.split("\n");
  let kept = lines.length > indexLineLimit ? lines.slice(0, indexLineLimit).join("\n") : content;
  let truncated = lines.length > indexLineLimit;
  if (Buffer.byteLength(kept, "utf8") > indexByteLimit) {
    // Cắt giữa ký tự nhiều byte cho ra U+FFFD; bỏ phần đó.
    kept = Buffer.from(kept, "utf8").subarray(0, indexByteLimit).toString("utf8").replace(/�+$/, "");
    truncated = true;
  }
  return { content: kept, truncated };
}

const locks = new Map<string, Promise<unknown>>();

// Nhiều Worker ghi cùng memory: tuần tự hoá thao tác ghi theo thư mục trong tiến trình daemon.
function exclusive<T>(location: MemoryLocation, run: () => Promise<T>): Promise<T> {
  const key = memoryDir(location);
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.catch(() => {});
  locks.set(key, settled);
  void settled.then(() => {
    if (locks.get(key) === settled) locks.delete(key);
  });
  return next;
}

async function readText(location: MemoryLocation, file: string) {
  try {
    return await readContained(location.root, [...location.segments, file], memoryFileByteLimit);
  } catch (error) {
    throw new MemoryError(`Không đọc được ${file}: ${(error as Error).message}`);
  }
}

export async function readMemoryFile(location: MemoryLocation, file: string) {
  assertMemoryFileName(file);
  const text = await readText(location, file);
  if (text === undefined) throw new MemoryError(`Không có tệp memory "${file}".`);
  return text;
}

async function listTopics(location: MemoryLocation): Promise<TopicEntry[]> {
  let entries;
  try {
    entries = await listContained(location.root, [...location.segments], maxDirectoryEntries + 1);
  } catch (error) {
    throw new MemoryError(`Không đọc được thư mục memory: ${(error as Error).message}`);
  }
  // Danh sách thiếu sẽ làm mục lục sinh lại mất topic: báo lỗi thay vì cắt im lặng.
  if (entries.length > maxDirectoryEntries) {
    throw new MemoryError(`Thư mục memory có hơn ${maxDirectoryEntries} mục. Dọn các tệp không phải topic khỏi ${join(location.root, ...location.segments)}.`);
  }
  const files = entries.filter((entry) => entry.isFile() && fileNamePattern.test(entry.name) && !isIndexName(entry.name)).map((entry) => entry.name);
  const topics: TopicEntry[] = [];
  for (const file of files) {
    const text = await readText(location, file).catch((error: Error) => error);
    if (text instanceof Error || text === undefined) {
      topics.push({ file, status: "invalid", problem: text instanceof Error ? text.message : "không đọc được" });
      continue;
    }
    const topic = parseTopic(text);
    topics.push(topic.status === "ok" ? { file, status: "ok", ...topic.meta } : { file, status: "invalid", problem: topic.problem });
  }
  return topics;
}

// Ghi chú hiện tại của MEMORY.md (đọc thẳng tệp, không qua danh sách thư mục); null khi chưa có.
async function currentNotes(location: MemoryLocation) {
  const text = await readText(location, memoryIndexFile);
  return text === undefined ? null : splitIndex(text);
}

export async function readMemorySnapshot(location: MemoryLocation): Promise<MemorySnapshot> {
  const topics = await listTopics(location);
  const notes = await currentNotes(location);
  return { notes: notes === null ? null : truncateNotes(notes), topics };
}

async function writeText(location: MemoryLocation, file: string, text: string) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > memoryFileByteLimit) {
    throw new MemoryError(`Tệp ${file} dài ${bytes} byte, vượt giới hạn ${memoryFileByteLimit}. Tách sang topic khác.`);
  }
  try {
    await ensureGitignore(location);
    await writeContained(location.root, [...location.segments, file], text, true, memoryFileByteLimit);
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    throw new MemoryError(`Không ghi được ${file}: ${(error as Error).message}`);
  }
}

// Memory ở lại trên máy: `.gitignore` chứa `*` trong thư mục memory, không đụng `.gitignore` của repo.
async function ensureGitignore(location: MemoryLocation) {
  const segments = [...location.segments, ".gitignore"];
  if ((await readContained(location.root, segments)) !== undefined) return;
  try {
    await writeContained(location.root, segments, "*\n", false);
  } catch (error) {
    // Đã có tệp do lần ghi song song tạo; giữ nguyên.
    if ((await readContained(location.root, segments)) === undefined) throw error;
  }
}

// Ghi lại MEMORY.md: giữ ghi chú, sinh lại khối mục lục từ header các topic hiện có.
async function rebuildIndex(location: MemoryLocation, notes?: string) {
  const topics = await listTopics(location);
  await writeText(location, memoryIndexFile, formatIndex(notes ?? (await currentNotes(location)) ?? "", topics));
}

function assertFits(file: string, text: string) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > memoryFileByteLimit) {
    throw new MemoryError(`Tệp ${file} sẽ dài ${bytes} byte, vượt giới hạn ${memoryFileByteLimit}. Rút gọn ghi chú hoặc gộp bớt topic.`);
  }
}

// Agent chỉ viết phần ghi chú; khối mục lục trong content (nếu có) bị bỏ và sinh lại.
export async function writeMemoryNotes(location: MemoryLocation, content: string) {
  return exclusive(location, () => rebuildIndex(location, splitIndex(content)));
}

// Kiểm mục lục mới vừa giới hạn trước khi đổi topic; ghi mục lục lỗi thì trả topic về bản cũ.
// `create` từ chối khi topic đã có (so tên không phân biệt hoa/thường).
export async function writeTopic(location: MemoryLocation, file: string, input: { meta: unknown; body: string }, options: { create?: boolean } = {}) {
  assertMemoryFileName(file);
  if (isIndexName(file)) throw new MemoryError(`${memoryIndexFile} là mục lục, không phải topic.`);
  const parsed = topicMetaSchema.safeParse(input.meta);
  if (!parsed.success) throw new MemoryError(`Header của topic "${file}" không hợp lệ (cần name, description một dòng; metadata tuỳ chọn): ${describeIssues(parsed.error)}.`);
  const text = formatTopic(parsed.data, input.body);
  assertFits(file, text);
  return exclusive(location, async () => {
    const topics = await listTopics(location);
    const existing = topics.find((topic) => topic.file.toLowerCase() === file.toLowerCase());
    if (existing && existing.file !== file) throw new MemoryError(`Đã có topic "${existing.file}" (khác hoa/thường); dùng đúng tên đó.`);
    // Kiểm cả tệp đích trực tiếp, không chỉ dựa vào danh sách.
    if (options.create && (existing || (await readText(location, file)) !== undefined)) {
      throw new MemoryError(`Đã có topic "${file}". Mở topic đó để sửa hoặc chọn tên khác.`);
    }
    if (!existing && topics.length >= maxTopics) throw new MemoryError(`Memory đã có ${maxTopics} topic, tối đa. Gộp hoặc xoá bớt topic trước.`);
    const next = [...topics.filter((topic) => topic.file !== file), { file, status: "ok" as const, ...parsed.data }]
      .sort((a, b) => a.file.localeCompare(b.file));
    const index = formatIndex((await currentNotes(location)) ?? "", next);
    assertFits(memoryIndexFile, index);
    const previous = existing ? await readText(location, file) : undefined;
    await writeText(location, file, text);
    try {
      await writeText(location, memoryIndexFile, index);
    } catch (error) {
      await (previous === undefined
        ? removeContained(location.root, [...location.segments, file])
        : writeText(location, file, previous)).catch(() => {});
      throw error;
    }
    return parsed.data;
  });
}

export async function deleteTopic(location: MemoryLocation, file: string) {
  assertMemoryFileName(file);
  if (isIndexName(file)) throw new MemoryError(`${memoryIndexFile} là mục lục, không xoá được; ghi lại phần ghi chú thay vì xoá.`);
  // Như writeTopic: dựng và kiểm mục lục mới trước khi xoá; ghi mục lục lỗi thì trả topic lại.
  return exclusive(location, async () => {
    const previous = await readText(location, file);
    if (previous === undefined) throw new MemoryError(`Không có tệp memory "${file}".`);
    const topics = (await listTopics(location)).filter((topic) => topic.file !== file);
    const index = formatIndex((await currentNotes(location)) ?? "", topics);
    assertFits(memoryIndexFile, index);
    try {
      await removeContained(location.root, [...location.segments, file]);
    } catch (error) {
      throw new MemoryError(`Không xoá được ${file}: ${(error as Error).message}`);
    }
    try {
      await writeText(location, memoryIndexFile, index);
    } catch (error) {
      await writeText(location, file, previous).catch(() => {});
      throw error;
    }
  });
}

// Phần ghi chú đầy đủ của MEMORY.md (không cắt như trong prompt), dùng cho màn Settings.
export async function readMemoryNotes(location: MemoryLocation) {
  const text = await readText(location, memoryIndexFile);
  return text === undefined ? null : splitIndex(text);
}

export async function readTopic(location: MemoryLocation, file: string): Promise<TopicDocument> {
  if (isIndexName(file)) throw new MemoryError(`${memoryIndexFile} là mục lục, không phải topic.`);
  return parseTopic(await readMemoryFile(location, file));
}
