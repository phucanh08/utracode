# 0004. Mặc định model nằm trong `AGENT.md`, ghi theo tên dòng

**Status:** Accepted

## Context

Mỗi lần giao việc không nên phải chọn lại model; chi phí cần theo độ khó. Ghim ID có phiên bản khiến agent và workflow tiếp tục chạy bản cũ khi host đã có bản mới.

## Decision

`provider`, `model`, `effort` là tuỳ chọn trong `AGENT.md`. Có thì dùng, trừ khi người dùng yêu cầu model cụ thể hoặc bên gọi tự chọn khác. `model` mặc định là **tên dòng** và chạy bản mới nhất của dòng đó trên host; ID đầy đủ chỉ dùng khi người dùng chỉ định phiên bản, và được giữ nguyên. Áp dụng cho agent đi kèm, agent và workflow tạo mới, slash command và Bot. Mặc định đi kèm: `explorer` claude/haiku (low), `verifier` codex/sol (medium), `code-reviewer` và `planner` claude/opus (high), các agent còn lại claude/sonnet (medium); `worker` không có mặc định.

Đã loại: danh sách dòng/phiên bản ghi trong mã (vẫn phải sửa code khi có bản mới) và model `isDefault` của host (có thể là bản cũ).

## Consequences

Mặc định chỉ áp khi cùng provider với lựa chọn; ghi đè sang provider khác phải truyền cả `model` và `effort`. Verifier mặc định khác provider reviewer để kiểm chứng chéo. Bản mới được dùng ngay, kể cả khi giá, effort hoặc hành vi khác bản trước; cần ổn định thì ghim ID. Hợp đồng và giới hạn: [architecture.md](../architecture.md#provider-model-và-effort).

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:15,24` (D5, D14) (plan đã gỡ khỏi index; tra bằng `git show`). Tên dòng: yêu cầu người dùng 2026-12-22. Mã hiện tại: `.utracode/agents/*/AGENT.md`, `shared/models.ts`, `server/worker-model.ts`.
