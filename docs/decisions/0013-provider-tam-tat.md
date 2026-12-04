# 0013. Provider tạm tắt và kiểm chứng cùng provider khác model

**Status:** Accepted

## Context

Một provider có thể bị người dùng tắt hoặc hết quota trong lúc cần kiểm chứng chéo.

## Decision

`disabledProviders` lưu ở `settings.json` dưới `plugin-data/utracode/`, đọc mỗi lần chọn model. Agent hoặc bước mặc định dùng provider bị tắt thì chuyển sang provider còn lại. Nếu provider khác duy nhất bị loại thì kiểm chứng chạy cùng provider, khác model, kèm cảnh báo `sameProviderVerification`.

## Consequences

Không tắt được mọi provider. Đổi cấu hình giữa run có thể làm verifier báo trùng provider. Mô tả: [architecture.md](../architecture.md#provider-tạm-tắt).

## Nguồn

Quyết định gốc: plans/261204-0759-distill-skills-to-workflows/plan.md:33 (D9) (kế hoạch tạm, không còn trong git). Mã hiện tại: `server/worker-model.ts:59,137-152`.
