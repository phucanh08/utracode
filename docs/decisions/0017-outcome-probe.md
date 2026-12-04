# 0017. Proof thêm Outcome probe; writer được phản bác finding bằng evidence

**Status:** Accepted

## Context

Test xanh chưa chứng minh outcome người dùng cần; writer cần đường phản bác thay vì âm thầm bỏ qua finding.

## Decision

Khi brief có outcome quan sát được, writer chạy đúng kịch bản đó trên SHA cuối và dán output. Bug fix: đổi tham số theo hướng "vá triệu chứng" mà lỗi còn thì chưa phải gốc. Phát hiện lỗi ngoài owned scope thì ghi finding kèm evidence gửi lead, không sửa. Không đồng ý finding thì phản bác bằng evidence ở handoff vòng sau.

## Consequences

Mức proof này bổ sung L1–L3, không thay thế.

## Nguồn

Quyết định gốc: plans/261204-1325-slp-gap-now/plan.md:92 (X1) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/agents/implementer/references/writer-rules.md:49,69`.
