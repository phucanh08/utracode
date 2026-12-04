# 0006. `tools` là allowlist; Claude chặn bằng `disallowedTools`, Codex chỉ có lời nhắc

**Status:** Accepted

## Context

Cần giới hạn công cụ cho agent chỉ đọc, nhưng Paseo 0.18.2 không có cơ chế allowlist thật.

## Decision

`tools` trong `AGENT.md` là allowlist, `disallowedTools` giữ song song. Trên Claude, plugin gửi `disallowedTools` = built-in − `tools` − ToolSearch ∪ `disallowedTools`; không gửi khoá `tools` vì Paseo từ chối (`Unrecognized key: "tools"`). Trên Codex không có cơ chế chặn (rà 2026-12-04), plugin chỉ thêm lời nhắc vào prompt và không ánh xạ sang mode Codex.

## Consequences

Danh sách built-in của Claude Code là hằng cố định (`claudeBuiltInTools`); built-in mới phải bổ sung tay. Agent có `tools` chạy trên Codex vẫn ghi được tệp: cần chặn thật thì chọn agent Claude. Đổi lại khi Paseo thêm mode read-only cho Codex. Mô tả: [architecture.md](../architecture.md#giới-hạn-công-cụ-tools).

## Nguồn

Quyết định gốc: `eb0d85e:plans/261203-2022-claude-parity/plan.md:17,28,32` (D7, D18, ghi chú D19); bằng chứng Codex trong CHANGELOG.md (PR #3) (plan đã gỡ khỏi index; tra bằng `git show`). Mã hiện tại: `shared/profiles.ts:72-104`.
