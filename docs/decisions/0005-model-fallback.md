# 0005. Model mặc định không dùng được thì tự chọn model khác

**Status:** Accepted

## Context

Model mặc định có thể không tồn tại, provider không khả dụng hoặc hết quota.

## Decision

Plugin tự chọn model khác (ưu tiên cùng provider, rồi provider còn lại; bản mới nhất cùng dòng với model `isDefault`; không chọn lại model đang lỗi, kể cả bản `[1m]` của nó), giữ effort nếu hợp lệ và ghi thông báo vào kết quả. Model do bên gọi truyền rõ không bị thay: sai thì trả lỗi kèm lựa chọn hợp lệ. `create_worker` bị rate limit lúc chạy chỉ báo Main kèm gợi ý model, không tự tạo lại. Chưa thêm trường `fallback:` trong `AGENT.md`.

## Consequences

Bước `agent()` của script bị rate limit chạy lại một lần với model dự phòng. Mô tả: [architecture.md](../architecture.md#provider-model-và-effort).

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:16,25-26` (D6, D15, D16) (plan đã gỡ khỏi index; tra bằng `git show`). Mã hiện tại: `server/worker-model.ts` (`chooseAlternative`).
