#!/bin/sh
# Đóng gói plugin thành dist/utracode/ và dist/utracode.zip (định dạng release, cài bằng `paseo plugin install`).
# Module Paseo cấp sẵn để ngoài bundle; phần còn lại (yaml, acorn, mã plugin) gộp vào.
set -eu
cd "$(dirname "$0")/.."
command -v bun >/dev/null || { echo 'Cần bun để build.' >&2; exit 1; }
npm run --silent sync:agents
rm -rf dist
mkdir -p dist/utracode
bun build index.server.ts --target=node --format=esm --outfile=dist/utracode/index.server.ts \
  --external @getpaseo/plugin/server --external zod
bun build index.client.tsx --target=browser --format=esm --outfile=dist/utracode/index.client.tsx \
  --external react --external react/jsx-runtime --external react-native --external @tanstack/react-query \
  --external @getpaseo/plugin/client --external @getpaseo/plugin/client/ui
# Bộ nạp plugin của Paseo 0.19.x không có import.meta.url, nên createRequire(import.meta.url) của Bun làm plugin
# không nạp được. Bundle chỉ require("process") và require("buffer") (từ yaml): thay bằng import ESM.
server=dist/utracode/index.server.ts
line='var __require = /* @__PURE__ */ createRequire(import.meta.url);'
grep -qF "$line" "$server" || { echo "Không thấy dòng createRequire cần thay trong $server; kiểm lại bản build." >&2; exit 1; }
node -e '
const fs = require("node:fs");
const [file, line] = process.argv.slice(1);
const required = new Set([...fs.readFileSync(file, "utf8").matchAll(/__require\("([^"]+)"\)/g)].map((m) => m[1]));
const allowed = new Set(["process", "buffer"]);
const extra = [...required].filter((id) => !allowed.has(id));
if (extra.length) { console.error("Bundle require thêm module chưa xử lý: " + extra.join(", ")); process.exit(1); }
const shim = [
  "import * as __nodeProcess from \"node:process\";",
  "import * as __nodeBuffer from \"node:buffer\";",
  "var __require = (id) => ({ process: __nodeProcess.default ?? __nodeProcess, buffer: __nodeBuffer })[id];",
].join("\n");
fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(line, shim));
' "$server" "$line"
if grep -q 'import\.meta\.url' "$server" dist/utracode/index.client.tsx; then
  echo 'Bundle vẫn dùng import.meta.url.' >&2
  exit 1
fi
cp paseo-plugin.json dist/utracode/
(cd dist && zip -qr utracode.zip utracode)
echo "Đã build dist/utracode/ và dist/utracode.zip"
