# P4 — provider/model/effort mặc định trong AGENT.md (D5, D14)

Phụ thuộc: không.

## Mục tiêu
Agent khai báo model mặc định (tuỳ chọn). Có thì dùng luôn; người dùng yêu cầu model cụ thể hoặc yêu cầu tự chọn thì Main truyền tham số ghi đè.

## Thay đổi
- Gộp parser: `scripts/sync-agents.mjs:10-62` import `server/library/agent-file.ts` (Node chạy `.ts` trực tiếp, test đã làm vậy ở `test/run-workflow.test.mjs:13`). Thêm cờ cho `worker` không có `mode`.
- Frontmatter mới: `provider` (codex|claude), `model` (nhận cả `provider/model`), `effort`. Cập nhật schema `agent-file.ts:13-20`, `shared/library.ts:28-52`, `serializeAgentFile` (`:55-57`), UI `client/agents-settings.tsx:16-36,173`.
- `create_worker` (`index.server.ts:229-233,405-407`): tham số ghi đè từng trường → không có thì mặc định của agent → không có thì lỗi như hiện tại. Tương tự `agent()` (`server/workflow/agents.ts:117-126`) và `create_workflow_maker` (`index.server.ts:256`).
- `review-verify.workflow.js`: nới yêu cầu bắt buộc `args.reviewer`/`verifier`.
- Đặt mặc định cho 11 agent đi kèm (D14): explorer `claude/claude-haiku-5-5` low · verifier `codex/gpt-6.2-sol` medium · code-reviewer, planner `claude/claude-opus-5-5` high · còn lại `claude/claude-sonnet-5-5` medium.

## Test
Dùng mặc định · ghi đè một phần · agent không có mặc định vẫn báo lỗi · round-trip lưu bản tuỳ chỉnh · sync sinh đúng file generated.

## Rủi ro
Verifier mặc định cùng provider với reviewer → Main vẫn phải ghi đè để giữ kiểm chứng chéo; ghi vào prompt Main (P8).
