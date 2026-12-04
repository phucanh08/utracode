# 0008. Agent references nạp theo yêu cầu qua `read_agent_reference`

**Status:** Accepted

## Context

Tài liệu tra cứu dài của agent không nên nằm sẵn trong system prompt.

## Decision

Tài liệu kèm agent đặt ở `.utracode/agents/<id>/references/`. System prompt chỉ liệt kê tên tệp; nội dung đọc bằng tool `read_agent_reference` (`agent`, `path`). Nội dung ngắn thì nhúng thẳng vào workflow `.md`.

## Consequences

Bản đi kèm được biên dịch vào `server/agent-references.generated.ts` bởi `scripts/sync-agents.mjs`; sửa nguồn phải chạy `npm run sync:agents`. Giới hạn kích thước: [architecture.md](../architecture.md#references-của-agent).

## Nguồn

Quyết định gốc: plans/261204-0759-distill-skills-to-workflows/plan.md:27,34 (D1, D8) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/agents/*/references/`, `server/agent-references.generated.ts`.
