# 0014. Việc nhỏ: Main tự làm hoặc giao đúng một Worker, không dựng workflow

**Status:** Accepted

## Context

Dựng WorkFlow Maker và clarify-task cho việc một lệnh tốn hơn chính việc đó.

## Decision

Việc nhỏ (một tệp, một lệnh, review diff ngắn): Main tự làm hoặc giao đúng một Worker không kèm workflow; không gọi WorkFlow Maker hay `clarify-task`. Việc cần phản hồi liên tục (UI/UX) thì Main làm cùng người dùng. "Không hai writer trên cùng checkout" giữ nguyên; Main tự sửa tệp cũng là writer.

## Consequences

Chưa có ngưỡng số tệp hoặc dòng; thêm khi thấy Main tự làm việc "nhỏ" rồi diff vượt ngưỡng.

## Nguồn

Quyết định gốc: plans/261204-1325-slp-gap-now/plan.md:52-57 (G7) (kế hoạch tạm, không còn trong git). Mã hiện tại: `index.server.ts:33` (`mainInstructions`).
