# P2 — Kết quả workflow đầy đủ qua file (D1)

Phụ thuộc: P1.

## Mục tiêu
Main nhận kết quả workflow không bị cắt, giống Claude: preview + đường dẫn file, đọc tiếp khi cần.

## Thay đổi
- `server/workflow/runner.ts:12,131-133`: bỏ `maxResultLength`/`clip` cho kết quả. Vẫn giới hạn log và lỗi.
- IPC sandbox → runner (`server/workflow/sandbox-child.cjs:4`, fallback preview 6000 ở `:99-101`): gửi kết quả theo chunk `done_chunk` (~16K ký tự, sau escape vẫn < 128 KiB) rồi `done_end{count}`. Runner ráp lại, trần 8 MiB, vượt thì báo lỗi rõ.
- Ghi `result.json` (P1) trước khi báo Main. Tin `[UtraCode]`: ~4.000 ký tự đầu + đường dẫn + số byte.
- Tool dự phòng `read_workflow_result(runId, offset, limit ≤ 32k)`: chỉ đọc run cùng workspace với người gọi; đăng ký cạnh `run_workflow` (`index.server.ts:500-501`). Lý do: Main chạy Claude ở mode default bị hỏi quyền khi đọc ngoài workspace.
- Nhớ chạy `sync:agents`/sinh lại `assets.generated.ts` sau khi sửa `sandbox-child.cjs`.

## Test
Kết quả 500 KiB về đủ · chunk đúng thứ tự · vượt 8 MiB báo lỗi · `read_workflow_result` đọc đúng offset · từ chối run khác workspace.

## Rủi ro
Heap sandbox 64 MB khi stringify kết quả lớn → trần 8 MiB.
