# Đóng góp cho UtraCode

Tổng quan kiến trúc và hành vi nằm ở [OVERVIEW.md](OVERVIEW.md); đọc nó trước khi sửa. Tệp này chỉ nói về cách làm việc trong repo.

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

Sau khi sửa, chạy `npm run sync:agents`, `npm test` và `npm run typecheck`. Thứ tự ưu tiên khi nạp (repo, host, đi kèm) và các giới hạn khác: xem mục "Tuỳ chỉnh workflow và agent" trong [OVERVIEW.md](OVERVIEW.md#tuỳ-chỉnh-workflow-và-agent). Thay đổi hành vi thì cập nhật OVERVIEW.md cùng PR.

## Nhánh, commit và PR

Theo lịch sử repo (đây là quy ước đã thấy, chưa có quy định thành văn):

- Nhánh tách từ `main`, tên dạng `feat/<tên>`, `fix/<tên>`, `docs/<tên>`.
- Commit theo kiểu conventional, mô tả bằng tiếng Việt: `feat: ...`, `fix: ...`, `docs: ...`.
- Gộp vào `main` bằng pull request (merge commit), một PR cho một nhánh.
- Bug fix và tính năng có contract nên kèm test; expected lấy từ spec hoặc bug report, không sửa assertion cho khớp output hiện tại.
