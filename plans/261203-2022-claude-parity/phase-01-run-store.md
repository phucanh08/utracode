# P1 — Lưu run trên đĩa

Phụ thuộc: không. Nền cho P2 (kết quả file) và P3 (resume).

## Mục tiêu
Trạng thái và kết quả mỗi run `run_workflow` được lưu bền trên host thay vì chỉ trong bộ nhớ.

## Thay đổi
- File mới `server/workflow/run-store.ts`.
- Thư mục `$PASEO_HOME/plugin-data/utracode/runs/<runId>/`:
  - `run.json`: workflow, hash nguồn, `callerId`, `workspaceId`, trạng thái (`running`/`done`/`failed`/`interrupted`/`aborted`), thống kê token/agent.
  - `steps.jsonl`: mỗi dòng một lời gọi `agent()` đã xong (cache key, kết quả, token) — dùng cho P3.
  - `result.json`: kết quả cuối — dùng cho P2.
- `server/library/files.ts:7`: tách giới hạn 128 KiB thành tham số; run store dùng giới hạn riêng (kết quả ≤ 8 MiB). Giữ chặn symlink, quyền `0o600`/`0o700`, ghi atomic.
- Khởi động plugin (`index.server.ts:435-446`): run còn `running` → `interrupted`.
- Dọn (D10): giữ 7 ngày, tối đa 50 run, tổng ≤ 200 MiB, xoá cũ nhất trước, không xoá run đang chạy. Chạy lúc khởi động và trước khi tạo run mới.

## Test
Ghi/đọc vòng tròn · dọn theo tuổi/số lượng/dung lượng · bỏ qua run đang chạy · chặn symlink · đánh dấu `interrupted` khi khởi động.

## Rủi ro
Lấp đầy đĩa nếu dọn lỗi → test giới hạn dung lượng. Ghi đồng thời từ nhiều run → mỗi run một thư mục, chỉ append `steps.jsonl`.
