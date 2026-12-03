# P8 — Tài liệu và prompt

Phụ thuộc: P1–P7.

## Thay đổi
- `OVERVIEW.md`: lưu run + dọn, kết quả qua file + `read_workflow_result`, resume, model mặc định + dự phòng, `tools`, fork. Sửa đoạn "trạng thái run nằm trong bộ nhớ".
- `shared/profiles.ts:6-14` (`workerSelection`) và `index.server.ts:29-36` (`mainInstructions`):
  - Agent có model mặc định thì không cần truyền provider/model/effort, trừ khi người dùng yêu cầu model cụ thể hoặc tự chọn.
  - Kiểm chứng chéo: ghi đè provider của verifier khi trùng provider với bên tạo kết quả.
  - Cách dùng `resumeFromRunId`, `read_workflow_result`, `fork`.
- `.utracode/agents/references/agent-template.md`, `workflow-template.md`: field mới.

## Kiểm chứng
`npm run typecheck`, `npm test`; smoke test trên host theo plan.md.
