import { parse } from "yaml";
import { z } from "zod";

// Đọc và kiểm `.utracode/commands/<name>.md`. Dùng ở sync-agents và test.
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const metadataSchema = z.object({
  description: z.string().trim().min(1),
  argumentHint: z.string(),
  argumentDefault: z.string().optional(),
  title: z.string().trim().min(1).optional(),
}).strict();

export function parseCommandFile(file, source) {
  const fail = (message) => new Error(`.utracode/commands/${file}: ${message}`);
  if (!file.endsWith(".md")) throw fail("tệp phải có đuôi .md.");
  const name = file.slice(0, -3);
  if (!namePattern.test(name)) throw fail(`tên lệnh "${name}" không hợp lệ (chỉ [a-z0-9-], không bắt đầu/kết thúc bằng "-").`);
  const match = source.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw fail("thiếu frontmatter YAML (---).");
  let raw;
  try {
    raw = parse(match[1]);
  } catch (error) {
    throw fail(`frontmatter không phải YAML hợp lệ: ${error.message}`);
  }
  const metadata = metadataSchema.safeParse(raw);
  if (!metadata.success) throw fail(z.prettifyError(metadata.error));
  const template = match[2].trim();
  if (!template) throw fail("thân tệp (prompt mẫu) trống.");
  return { name, ...metadata.data, template };
}

/** `files`: [{ file, source }]. Trùng tên thì báo lỗi nêu cả hai tệp. */
export function parseCommandFiles(files) {
  const seen = new Map();
  return files.map(({ file, source }) => {
    const command = parseCommandFile(file, source);
    const previous = seen.get(command.name);
    if (previous) throw new Error(`.utracode/commands/${file}: trùng tên lệnh "${command.name}" với ${previous}.`);
    seen.set(command.name, file);
    return command;
  }).sort((a, b) => a.name.localeCompare(b.name));
}
