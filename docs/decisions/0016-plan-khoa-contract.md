# 0016. Plan khoá contract, không khoá implementation

**Status:** Accepted

## Context

Plan ghi path và tên hàm bị reviewer coi như hợp đồng, phạt writer làm tốt hơn.

## Decision

Bảng item của plan mô tả phạm vi cộng contract (hành vi hứa, input hợp lệ, state, ownership, biểu diễn lỗi, test chứng minh); path và tên hàm gắn nhãn "gợi ý". Mỗi item có "Bỏ bước này có hại gì?". Code tạm ghi intent, hạn dùng và test chứng minh sẽ xoá. Reviewer coi EXTRA là ngoài contract/outcome; chọn path khác gợi ý không phải EXTRA hay WRONG.

## Consequences

Brief `Owned scope` của Worker vẫn là path/glob (Main kiểm bằng `git show --stat`); người viết brief đổi phạm vi mô tả thành path/glob.

## Nguồn

Quyết định gốc: plans/261204-1325-slp-gap-now/plan.md:72-80 (N2) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/agents/planner/references/plan-template.md`, `.utracode/agents/code-reviewer/references/spec-compliance.md`.
