# 0001. Kết quả workflow ghi tệp, đọc qua `read_workflow_result`

**Status:** Accepted

## Context

Giao kết quả đầy đủ cho Main mà không cắt cụt và không bắt Main xin quyền đọc ngoài workspace.

## Decision

Bỏ cắt 6.000 ký tự. Kết quả đầy đủ ghi vào `result.json` của run; Main nhận bản xem trước ngắn kèm đường dẫn. Tool `read_workflow_result` đọc phần còn lại theo `nextOffset` làm kênh dự phòng, để tránh hỏi quyền đọc tệp ngoài workspace.

## Consequences

Kết quả tối đa 8 MiB nằm trên đĩa của daemon. Chỉ đọc được run `done` thuộc workspace hiện tại. Mô tả runtime: [architecture.md](../architecture.md#kết-quả-workflow).

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:11` (D1) (plan đã gỡ khỏi index; tra bằng `git show`). Mã hiện tại: `server/workflow/tool.ts:144`.
