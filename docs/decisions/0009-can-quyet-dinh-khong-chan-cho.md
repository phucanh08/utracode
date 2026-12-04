# 0009. `[CẦN QUYẾT ĐỊNH]`: câu hỏi trước việc do Main hỏi, giữa chừng không chặn chờ

**Status:** Accepted

## Context

Worker và script không hỏi được người dùng trực tiếp, nhưng đôi khi cần quyết định.

## Decision

Câu hỏi cần trước khi làm do Main tự hỏi (`clarify-task`, phần mở đầu của `brainstorm`). Câu hỏi phát sinh giữa chừng: Worker kết thúc lượt bằng khối `[CẦN QUYẾT ĐỊNH]` cố định, Main hỏi người dùng rồi chuyển lời. Script không chặn chờ: trả `{ status: "needs_decision", questions }` rồi kết thúc; chạy tiếp bằng `resumeFromRunId` cùng `args.decisions`.

## Consequences

Cần ADR resume ([0002](0002-resume.md)). Tin báo hoàn thành ghi rõ "CẦN QUYẾT ĐỊNH". Mô tả: [workflows.md](../workflows.md#cần-quyết-định-của-người-dùng).

## Nguồn

Quyết định gốc: plans/261204-0759-distill-skills-to-workflows/plan.md:28 (D2) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/workflows/predict-change.workflow.js:14,106`, `shared/profiles.ts:44-49`.
