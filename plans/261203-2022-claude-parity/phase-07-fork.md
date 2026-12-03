# P7 — Fork cho `create_worker` (D9, D17)

Phụ thuộc: P4.

## Mục tiêu
Worker con thừa kế context của agent gọi thay vì chỉ nhận handoff.

## Hiện trạng SDK
Paseo có `buildAgentForkContext` nhưng không có trên `PaseoApi` → plugin không gọi trực tiếp được (cần kiểm lại hợp lệ, xem plan.md).

## Thay đổi
- File mới `server/fork-context.ts`: dựng context từ `timeline.refetch` của agent gọi, trần ~100 KiB, ưu tiên phần gần nhất. Truyền qua `attachments: [{ type: "text", contextKind: "fork", ... }]`.
- `create_worker` thêm `fork: true`:
  - Mặc định kế thừa provider/model/effort của agent gọi; cho phép khác provider (D17).
  - Dùng vai trò Worker động; không nhận `agent`/`workflow` (báo lỗi nếu truyền).
  - Tầng = tầng cha + 1, vẫn kiểm giới hạn 3 tầng.
- Khi Paseo đưa fork lên `PaseoApi`, chỉ thay ruột `buildForkContext`.

## Test
Context ưu tiên phần gần nhất và không vượt trần · từ chối `fork` kèm `agent`/`workflow` · đúng tầng · fork khác provider chạy được.

## Rủi ro
Context lớn tốn token; timeline chứa dữ liệu nhạy cảm của agent cha được chuyển sang provider khác.
