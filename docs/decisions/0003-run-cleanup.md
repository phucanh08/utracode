# 0003. Dọn run cũ theo ba giới hạn

**Status:** Accepted

## Context

Run lưu bền trên đĩa sẽ phình mãi nếu không dọn.

## Decision

Dọn run cũ nhất trước theo ba giới hạn: quá 7 ngày, quá 50 run, tổng quá 200 MiB. Không bao giờ xoá run đang chạy.

## Consequences

Dữ liệu cũ hơn giới hạn mất, nên các phân tích dựa trên run (retro mode cơ chế) chỉ thấy 7 ngày gần nhất.

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:20` (D10) (plan đã gỡ khỏi index; tra bằng `git show`). Mã hiện tại: `server/workflow/run-store.ts:52-54`.
