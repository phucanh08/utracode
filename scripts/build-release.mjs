// Đóng gói plugin thành dist/utracode.zip để đính kèm release (install.sh, install.ps1 tải tệp này).
// Paseo build lại entry bằng esbuild (format cjs) rồi eval, nên bundle không được dùng import.meta:
// bản bun build trước đây chứa createRequire(import.meta.url) và hỏng khi load ("filename ... Received undefined").
// Cấu hình bám theo compileTarget của Paseo 0.19.x; external giữ đúng các module host cấp sẵn.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const out = `${dist}utracode/`;
const sdk = ["@getpaseo/plugin", "@getpaseo/plugin/*"];

await rm(dist, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  absWorkingDir: root,
  entryPoints: ["index.server.ts"],
  outfile: `${out}index.server.ts`,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  external: [...sdk, "zod"],
  logLevel: "warning",
});
await build({
  absWorkingDir: root,
  entryPoints: ["index.client.tsx"],
  outfile: `${out}index.client.tsx`,
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2020",
  jsx: "automatic",
  mainFields: ["module", "main"],
  loader: { ".svg": "text" },
  external: [...sdk, "@tanstack/react-query", "react", "react/jsx-runtime", "react-native", "zod"],
  logLevel: "warning",
});
await copyFile(`${root}paseo-plugin.json`, `${out}paseo-plugin.json`);

// Mô phỏng bước Paseo build lại sang cjs: import.meta sẽ thành rỗng, nên chặn từ lúc build.
for (const [file, platform] of [["index.server.ts", "node"], ["index.client.tsx", "neutral"]]) {
  const result = await build({
    absWorkingDir: out,
    entryPoints: [`${out}${file}`],
    bundle: true,
    format: "cjs",
    platform,
    jsx: "automatic",
    external: ["*"],
    write: false,
    logLevel: "silent",
  });
  const metaWarnings = result.warnings.filter((warning) => warning.id === "empty-import-meta");
  if (metaWarnings.length > 0) {
    throw new Error(`${file} dùng import.meta, Paseo sẽ load lỗi: ${metaWarnings[0].text}`);
  }
}

execFileSync("zip", ["-qr", "utracode.zip", "utracode"], { cwd: dist, stdio: "inherit" });
console.log(`Đã tạo ${dist}utracode.zip`);
