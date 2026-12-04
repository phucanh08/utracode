# 0004. Provider, model, effort mặc định nằm trong `AGENT.md`

**Status:** Accepted

## Context

Mỗi lần giao việc không nên phải chọn lại model; chi phí cần theo độ khó.

## Decision

`provider`, `model`, `effort` là tuỳ chọn trong `AGENT.md`. Có thì dùng, trừ khi người dùng yêu cầu model cụ thể hoặc bên gọi tự chọn khác. Mặc định đi kèm: `explorer` claude/haiku (low), `verifier` codex/gpt-6.2-sol (medium), `code-reviewer` và `planner` claude/opus (high), các agent còn lại claude/sonnet (medium); `worker` không có mặc định.

## Consequences

Mặc định chỉ áp khi cùng provider với lựa chọn; ghi đè sang provider khác phải truyền cả `model` và `effort`. Verifier mặc định khác provider reviewer để kiểm chứng chéo.

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:15,24` (D5, D14) (plan đã gỡ khỏi index; tra bằng `git show`). Mã hiện tại: `.utracode/agents/*/AGENT.md`, `scripts/sync-agents.mjs`.
