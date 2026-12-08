import { randomUUID } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const maxFileBytes = 128 * 1024;
const maxEntries = 500;

// Thư mục dữ liệu của plugin nằm dưới daemon home và dùng chung cho mọi client của host.
export function defaultDataDir() {
  return join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "utracode");
}

function hasCode(error: unknown, ...codes: string[]) {
  return codes.includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");
}

// Ghép đường dẫn con và từ chối kết quả nằm ngoài thư mục gốc.
export function containedPath(root: string, ...segments: string[]) {
  const base = resolve(root);
  const path = resolve(base, ...segments);
  if (!path.startsWith(base + sep)) throw new Error("Đường dẫn nằm ngoài thư mục cho phép.");
  return path;
}

// Trả đường dẫn thật, hoặc undefined khi chưa tồn tại. Từ chối liên kết tượng trưng nằm dưới gốc.
async function realContained(root: string, path: string) {
  let realRoot: string;
  let real: string;
  try {
    realRoot = await realpath(root);
    real = await realpath(path);
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return;
    throw error;
  }
  if (real !== join(realRoot, relative(resolve(root), path))) {
    throw new Error("Không dùng liên kết tượng trưng trong thư mục workflow và agent.");
  }
  return real;
}

export async function readContained(root: string, segments: string[], limit = maxFileBytes) {
  const real = await realContained(root, containedPath(root, ...segments));
  if (!real) return;
  let file;
  try {
    file = await open(real, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Chỉ đọc tệp thông thường.");
    if (stat.size > limit) throw new Error(`Tệp vượt giới hạn ${limit / 1024} KiB.`);
    let buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset <= limit) {
      if (offset === buffer.length) {
        const larger = Buffer.alloc(Math.min(limit + 1, Math.max(4096, offset * 2)));
        buffer.copy(larger);
        buffer = larger;
      }
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) return buffer.toString("utf8", 0, offset);
      offset += bytesRead;
    }
    throw new Error(`Tệp vượt giới hạn ${limit / 1024} KiB.`);
  } finally {
    await file.close();
  }
}

export async function listContained(root: string, segments: string[], limit = maxEntries): Promise<Dirent[]> {
  const real = await realContained(root, containedPath(root, ...segments));
  if (!real) return [];
  try {
    const entries = await readdir(real, { withFileTypes: true });
    return entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit);
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return [];
    throw error;
  }
}

// Tạo chuỗi thư mục con (0o700) dưới gốc, từ chối liên kết tượng trưng. Trả đường dẫn thật của thư mục chứa tệp.
async function ensureParent(root: string, path: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  let directory = await realpath(root);
  for (const segment of relative(resolve(root), dirname(path)).split(sep).filter(Boolean)) {
    directory = join(directory, segment);
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      if (!(await lstat(directory)).isDirectory()) {
        throw new Error("Không dùng liên kết tượng trưng trong thư mục workflow và agent.");
      }
    }
  }
  return directory;
}

// Nối một đoạn vào cuối tệp (tạo mới với 0o600), không theo liên kết tượng trưng.
export async function appendContained(root: string, segments: string[], content: string, limit = maxFileBytes, totalLimit = Infinity) {
  if (Buffer.byteLength(content) > limit) throw new Error(`Nội dung vượt giới hạn ${limit / 1024} KiB.`);
  const path = containedPath(root, ...segments);
  const directory = await ensureParent(root, path);
  const file = await open(
    join(directory, basename(path)),
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Chỉ ghi tệp thông thường.");
    if (stat.size + Buffer.byteLength(content) > totalLimit) throw new Error(`Tệp vượt giới hạn ${totalLimit / 1024} KiB.`);
    await file.appendFile(content);
  } finally {
    await file.close();
  }
}

// Ghi qua tệp tạm rồi đổi tên để không để lại tệp ghi dở.
export async function writeContained(
  root: string,
  segments: string[],
  content: string,
  overwrite: boolean,
  limit = maxFileBytes,
) {
  if (Buffer.byteLength(content) > limit) {
    throw new Error(`Nội dung vượt giới hạn ${limit / 1024} KiB.`);
  }
  const path = containedPath(root, ...segments);
  const directory = await ensureParent(root, path);
  const target = join(directory, basename(path));
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    if (overwrite) {
      await rename(temporary, target);
    } else {
      // link báo EEXIST khi đích đã có, nên không ghi đè bản đang tồn tại.
      await link(temporary, target);
      await unlink(temporary);
    }
  } catch (error) {
    await rm(temporary, { force: true });
    if (hasCode(error, "EEXIST")) throw new Error("Đã có bản tuỳ chỉnh với ID này.");
    throw error;
  }
}

export async function removeContained(root: string, segments: string[], removeDirectory = false) {
  const path = containedPath(root, ...segments);
  const directory = await realContained(root, dirname(path));
  if (!directory) return false;
  try {
    await unlink(join(directory, basename(path)));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return false;
    throw error;
  }
  if (removeDirectory) {
    await rmdir(directory).catch((error) => {
      if (!hasCode(error, "ENOTEMPTY", "EEXIST", "ENOENT")) throw error;
    });
  }
  return true;
}
