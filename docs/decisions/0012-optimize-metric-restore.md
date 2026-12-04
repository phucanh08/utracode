# 0012. `optimize-metric` khôi phục bằng `git restore` trong scope

**Status:** Accepted

## Context

Vòng tối ưu ghi vào repo; discard bằng `git revert` làm bẩn lịch sử.

## Decision

Discard khôi phục tệp trong scope bằng `git restore`; chỉ commit vòng được giữ. Bắt buộc cây sạch, chạy trên nhánh hoặc worktree riêng. Log từng vòng ghi ngoài cây (`git rev-parse --git-path`) để vòng sau không thử lại. Agent trả output thô cộng số theo schema; vòng keep được `verifier` khác provider đo lại trước khi commit.

## Consequences

Số đo là của agent, script chỉ kiểm số có trong output thô. Thay đổi ngoài scope không tự khôi phục (`opt-dirty`). Mô tả: [workflows.md](../workflows.md#optimize-metric).

## Nguồn

Quyết định gốc: plans/261204-0759-distill-skills-to-workflows/plan.md:32 (D6) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/workflows/optimize-metric.workflow.js:3,166`.
