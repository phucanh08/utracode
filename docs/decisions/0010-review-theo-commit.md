# 0010. Review mặc định theo commit, không theo working tree

**Status:** Accepted

## Context

Review working tree trộn thay đổi chưa commit và không tái lập được.

## Decision

Review lấy `git diff --merge-base <base>` cộng `git log <base>..HEAD`; `args.base` mặc định `main`. Reviewer đọc commit, không đọc cây làm việc. Base sai hoặc diff rỗng thì trả `no_review`, không gọi reviewer.

## Consequences

Writer phải commit trước khi review ([0011](0011-worker-commit-push-theo-brief.md)). Mô tả: [workflows.md](../workflows.md#review-verify).

## Nguồn

Quyết định gốc: plans/261204-0759-distill-skills-to-workflows/plan.md:29 (D3) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/workflows/review-verify.workflow.js:109-124`.
