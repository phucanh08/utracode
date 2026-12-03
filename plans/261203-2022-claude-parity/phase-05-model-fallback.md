# P5 — Tự chọn model dự phòng (D6, D15, D16)

Phụ thuộc: P4.

## Mục tiêu
Model mặc định của agent không có hoặc bị limit thì tự chọn model khác.

## Thay đổi
- Chỉ áp dụng khi lựa chọn đến từ mặc định của agent. Model người dùng chỉ định mà lỗi → báo lỗi như hiện tại.
- Phát hiện trước khi tạo (`server/worker-model.ts`): model không có trong `listModels` · provider không khả dụng (`providers.listAvailable`) · hết quota (`providers.listUsage`).
- Phát hiện lúc chạy: `lastError` khớp rate limit / 429 / quota / usage limit / overloaded.
  - `agent()` trong workflow: retry 1 lần bằng model dự phòng (`server/workflow/agents.ts:194-201`).
  - `create_worker` (D15): chỉ báo Main kèm gợi ý model, không tự tạo lại.
- Thứ tự chọn: cùng provider (model `isDefault`, không có thì model đầu) → provider còn lại. Effort: giữ nếu hợp lệ → `isDefault` → `medium` → lựa chọn đầu.
- Ghi log và báo trong kết quả: "Đã dùng Y thay cho X vì Z".
- Không thêm field `fallback:` (D16).

## Test
Model không tồn tại · provider không khả dụng · hết quota · lỗi 429 lúc chạy trong `agent()` · model người dùng chỉ định không bị thay.

## Rủi ro
Khớp chuỗi lỗi dễ sai theo provider → gom mẫu vào một hàm, có test.
