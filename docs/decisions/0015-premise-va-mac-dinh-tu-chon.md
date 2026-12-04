# 0015. Premise tách ràng buộc có nguồn khỏi lựa chọn đang dùng; mặc định tự chọn phải hiện ra

**Status:** Accepted

## Context

Đề bài nêu sẵn cách làm bị coi là bắt buộc dù có thể chỉ là một lựa chọn; người dùng không thấy Main tự quyết gì.

## Decision

Đề bài nêu cách làm mà chưa nêu vấn đề thì Main hỏi vấn đề trước. Brief giữ 8 trường; Premise tách ràng buộc có nguồn (không chất vấn) khỏi lựa chọn đang dùng (Worker được chất vấn bằng bằng chứng; đổi phạm vi hoặc hành vi thì `[CẦN QUYẾT ĐỊNH]`). Báo cáo của Main theo 5 mục (brief, ràng buộc kèm nguồn, mặc định Main tự chọn, bất đồng/Defer chưa giải, Unknown), bỏ mục rỗng. Mặc định Worker tự chọn ghi kèm nhãn.

## Consequences

`clarify-task` thêm dòng Open assumptions và Questionable choices, không đổi "6 ô". Trigger có thể làm Main hỏi thừa; giới hạn chỉ khi chạm boundary hoặc không có nguồn.

## Nguồn

Quyết định gốc: plans/261204-1325-slp-gap-now/plan.md:59-70 (G6, G1) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/agents/workflow-maker/references/workflow-template.md:24`, `.utracode/workflows/clarify-task.md`.
