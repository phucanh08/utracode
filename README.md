# UtraCode

Plugin Paseo điều phối nhiều agent theo vai trò (Main → lead → member) cho Codex và Claude. Plugin cung cấp `create_worker`, `create_workflow_maker`, `run_workflow`, thư viện agent và workflow đi kèm, cùng màn **Settings → Plugins → UtraCode** để xem và tuỳ chỉnh chúng.

Tài liệu chi tiết (mô hình Worker, workflow, provider/model, resume, lưu run) nằm ở [docs/architecture.md](docs/architecture.md) và [docs/workflows.md](docs/workflows.md); mục lục ở [AGENTS.md](AGENTS.md). README này chỉ đủ để bắt đầu.

## Yêu cầu

- Paseo `>=0.19.0` (khai báo trong [paseo-plugin.json](paseo-plugin.json)).
- Node.js và npm để chạy test và typecheck. Repo không ghi phiên bản Node tối thiểu (`engines` không có); test dùng `node --test`.

## Cài đặt và dùng thử

Repo này là một plugin Paseo (`id: utracode`, điểm vào `index.server.ts` và `index.client.tsx`). Quy trình cài plugin cục bộ vào Paseo **chưa được xác minh trong repo này**: hãy làm theo tài liệu của Paseo (skill `paseo-plugin` hoặc trang Plugins trong Paseo) và trỏ tới thư mục repo. Sau khi cài, mở **Settings → Plugins → UtraCode** để xem tab **Workflows** và **Agents**.

Việc nên làm sau khi cài: gọi `run_workflow` hoặc `create_worker` với workflow `utracode:<id>` (xem danh sách trong [docs/workflows.md](docs/workflows.md)).

## Cấu trúc thư mục

| Đường dẫn | Nội dung |
|---|---|
| `paseo-plugin.json` | Manifest plugin (id, tên, phiên bản Paseo yêu cầu) |
| `index.server.ts`, `server/` | Phía server: công cụ, hook, Worker, runner workflow, lưu run |
| `index.client.tsx`, `client/` | Phía client: màn Settings cho Workflows và Agents; slash command đi kèm ([architecture.md](docs/architecture.md#slash-command)) |
| `shared/` | Kiểu và hàm dùng chung cho client và server |
| `.utracode/agents/`, `.utracode/workflows/`, `.utracode/commands/` | **Nguồn** của agent, workflow và slash command đi kèm |
| `scripts/sync-agents.mjs` | Sinh các tệp `*.generated.ts` từ `.utracode/` |
| `test/` | Test (`node --test`) |
| `docs/` | Tài liệu bền vững: kiến trúc, workflow, thuật ngữ, ADR |
| `plans/` | Dùng tạm cho plan và báo cáo, gitignore (không commit) |

## Lệnh phát triển

```bash
npm install
npm test               # node --test test/*.test.mjs
npm run typecheck      # tự chạy sync:agents trước, rồi tsc --noEmit
npm run sync:agents    # sinh lại các tệp *.generated.ts
```

Cách đóng góp: xem [CONTRIBUTING.md](CONTRIBUTING.md). Lịch sử thay đổi: [CHANGELOG.md](CHANGELOG.md).
