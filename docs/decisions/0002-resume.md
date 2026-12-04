# 0002. Resume workflow bằng `resumeFromRunId`

**Status:** Accepted

## Context

Run dài lỗi giữa chừng hoặc script cần sửa một bước thì chạy lại toàn bộ rất tốn token.

## Decision

Thêm `resumeFromRunId` vào `run_workflow`. Cache key mỗi bước là hash(prompt, opts) cộng hash định nghĩa agent, nên sửa `AGENT.md` thì bước đó chạy lại. Chỉ người tạo run hoặc tổ tiên của họ được resume (Main resume được run của Worker). Run cũ còn chạy thì tự abort, chờ dừng hẳn rồi mới resume.

## Consequences

Script rẽ nhánh theo `budget.spent()` có thể đi đường khác khi resume vì bước cache tốn 0 token. Không xác nhận được run cũ đã dừng thì từ chối. Mô tả: [architecture.md](../architecture.md#resume).

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:14,21-23` (D4, D11-D13) (plan đã gỡ khỏi index; tra bằng `git show`). Mã hiện tại: `server/workflow/tool.ts:74-81`.
