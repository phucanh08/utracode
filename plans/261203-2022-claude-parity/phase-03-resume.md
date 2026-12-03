# P3 — Resume `run_workflow` (D4, D11–D13)

Phụ thuộc: P1, P2; làm sau P5 vì cùng sửa `server/workflow/agents.ts`.

## Mục tiêu
Chạy lại run lỗi/đã sửa mà không chạy lại các bước `agent()` đã xong.

## Thay đổi
- Input mới `resumeFromRunId` (`server/workflow/tool.ts:26-33`). Run mới có `runId` mới, dùng script hiện tại (có thể đã sửa).
- Cache key (D13): sha256 JSON chuẩn hoá `(prompt, opts)` + hash định nghĩa agent hiệu lực + số thứ tự lần xuất hiện cho lời gọi trùng. Không dùng id lời gọi (không tất định khi song song).
- Chỉ cache kết quả khác `null`. Trúng cache trả ngay trong `request()` (`agents.ts:85-100`): không chiếm slot, không tính giới hạn 50 agent, 0 token; vẫn ghi vào `steps.jsonl` của run mới để resume nối tiếp.
- Báo cáo: "N bước dùng cache, tiết kiệm X token".
- Quyền (D11): cùng host, cùng workspace, người gọi là `callerId` gốc hoặc tổ tiên của nó.
- Run cũ còn chạy (D12): abort qua registry `AbortController`, chờ dừng hẳn rồi resume.

## Test
Resume sau khi sửa một bước chỉ chạy bước đó · sửa AGENT.md làm bước liên quan chạy lại · lời gọi trùng nội dung · từ chối người gọi không phải tổ tiên · abort run đang chạy.

## Rủi ro
`budget.spent()` khác giữa hai lần chạy → script rẽ nhánh khác. Ghi vào tài liệu.
