# Đóng góp cho UtraCode

Mục lục tài liệu ở [AGENTS.md](AGENTS.md); kiến trúc và hành vi ở [docs/architecture.md](docs/architecture.md) và [docs/workflows.md](docs/workflows.md), đọc trước khi sửa. Tệp này chỉ nói về cách làm việc trong repo.

## Thiết lập

```bash
npm install
npm test
npm run typecheck
```

Cả hai lệnh kiểm phải pass trước khi mở PR. `npm run typecheck` tự chạy `sync:agents` (qua `pretypecheck`) nên sẽ sinh lại các tệp `*.generated.ts`.

## Tệp sinh (`*.generated.ts`)

Các tệp sau do `scripts/sync-agents.mjs` sinh từ `.utracode/`, **không sửa tay**:

- `shared/agent-profiles.generated.ts`
- `shared/commands.generated.ts`
- `server/agent-references.generated.ts`
- `server/default-workflows.generated.ts`
- `server/workflow/assets.generated.ts`

Quy trình: sửa nguồn trong `.utracode/`, chạy `npm run sync:agents`, rồi commit nguồn và tệp sinh cùng nhau. Script báo lỗi nếu frontmatter sai hoặc agent/team tham chiếu không tồn tại.

## Thêm hoặc sửa agent và workflow

Bản đi kèm plugin nằm trong `.utracode/`:

- Agent: `.utracode/agents/<id>/AGENT.md`; tài liệu tra cứu kèm theo đặt ở `.utracode/agents/<id>/references/` (tối đa 3 cấp thư mục, 100 tệp, mỗi tệp ≤128 KiB).
- Workflow hướng dẫn: `.utracode/workflows/<id>.md` với frontmatter `description`, `agent` (lead), `team` (tuỳ chọn).
- Workflow script: `.utracode/workflows/<id>.workflow.js`.
- ID là slug viết thường, tối đa 64 ký tự; mỗi tệp tối đa 128 KiB.

Sau khi sửa, chạy `npm run sync:agents`, `npm test` và `npm run typecheck`. Thứ tự ưu tiên khi nạp (repo, host, đi kèm) và các giới hạn khác: xem mục "Tuỳ chỉnh workflow và agent" trong [docs/architecture.md](docs/architecture.md#tuỳ-chỉnh-workflow-và-agent). Thay đổi hành vi thì sửa đúng doc trong `docs/` cùng PR (luật viết docs ở [AGENTS.md](AGENTS.md#luật-viết-docs)); quyết định đổi thì cập nhật [docs/decisions/](docs/decisions/README.md).

## Thêm slash command

Tạo `.utracode/commands/<name>.md` (tên lệnh = tên tệp, `[a-z0-9-]`). Frontmatter: `description` (bắt buộc), `argumentHint` (bắt buộc, `""` được), `argumentDefault` và `title` (tuỳ chọn); thân tệp là prompt mẫu, `$ARGUMENTS` được thay bằng args. Chạy `npm run sync:agents` (sinh `shared/commands.generated.ts`; báo lỗi khi thiếu trường, tên sai hoặc trùng), thêm test nếu prompt có hợp đồng riêng, commit nguồn và tệp sinh cùng nhau. Cơ chế chạy lệnh: [docs/architecture.md](docs/architecture.md#slash-command).

## Build bản phát hành

`scripts/build-release.sh` (cần `bun`) chạy `sync:agents`, bundle `index.server.ts` và `index.client.tsx` vào `dist/utracode/` rồi nén `dist/utracode.zip`, đúng định dạng `scripts/install.sh` tải về. Module Paseo cấp sẵn (`@getpaseo/plugin/server`, `@getpaseo/plugin/client*`, `zod` phía server, React, React Native, React Query) để ngoài bundle. Bộ nạp plugin của Paseo 0.19.x không có `import.meta.url`, nên script thay `createRequire(import.meta.url)` mà Bun chèn bằng import ESM và dừng nếu bundle cần module khác `process`, `buffer`. Cài bản build cục bộ: `paseo plugin install <thư mục>/utracode`, cập nhật sau đó bằng `paseo plugin reload utracode`. Phát hành: đổi phiên bản ghi cứng trong `scripts/install.sh` và `scripts/install.ps1` (giữ `install.ps1` chỉ ASCII vì PowerShell 5.1 đọc asset theo ISO-8859-1), rồi tạo GitHub release theo tag đó với ba asset `utracode.zip`, `install.sh`, `install.ps1`.

## Nhánh, commit và PR

Theo lịch sử repo (đây là quy ước đã thấy, chưa có quy định thành văn):

- Nhánh tách từ `main`, tên dạng `feat/<tên>`, `fix/<tên>`, `docs/<tên>`.
- Commit theo kiểu conventional, mô tả bằng tiếng Việt: `feat: ...`, `fix: ...`, `docs: ...`.
- Gộp vào `main` bằng pull request (merge commit), một PR cho một nhánh.
- Bug fix và tính năng có contract nên kèm test; expected lấy từ spec hoặc bug report, không sửa assertion cho khớp output hiện tại.
