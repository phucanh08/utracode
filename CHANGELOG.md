# Changelog

Theo [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Repo chưa gắn tag hay phát hành phiên bản (`package.json` ở `0.0.0`), nên các thay đổi gom theo pull request đã merge vào `main`. Nội dung tóm từ `git log`.

## [Unreleased]

### Fixed — PR #3 (`fix/anti-pattern-guards`, 2026-12-04)

- Che (redact) secret trong context fork trước khi gửi cho Worker con.
- Runner ghi bước lỗi vào kết quả workflow (`failedSteps`, `partial`); script không trả `null` khi mọi bước lỗi.
- Kết quả `null` của thunk/stage được ghi theo từng bản; sửa redact (nháy escape, tuyến tính), `pipeline` chụp item một lần.

### Changed — PR #3

- `create_worker` thêm `allowSubWorkers` do harness chặn; gỡ lời nhắc ủy quyền trùng và mâu thuẫn.
- Ghi bằng chứng rằng Codex không có cơ chế chặn công cụ thật (giữ nguyên hành vi) và quyết định về kết quả không phải object / nghĩa của `partial` trong tài liệu.

### Added — PR #2 (`feat/distill-workflows`, 2026-12-04)

- Workflow mới: `clarify-task`, `commit-changes`, `ship-pr`, `brainstorm`, `research`, `retro`; nâng cấp `plan-changes`, `explore-codebase`, `update-documentation`, `code-review`, `implement-feature`, `write-tests`.
- Workflow script mới: `fix-bug`, `review-verify` (hai trục + adversarial), `security-audit`, `predict-change`, `plan-redteam`, `implement-verify`, `optimize-metric`.
- `read_agent_reference` và thư mục `references/` cho agent; quy tắc chung cho agent viết code (brief, handoff 6 ô, proof L1–L3, quy ước `[CẦN QUYẾT ĐỊNH]`).
- Provider tạm tắt (`disabledProviders`), chuyển provider mặc định.
- `retro` mode cơ chế đo Accept/Reject/Defer.

### Changed — PR #2

- Viết lại OVERVIEW.md.

### Added — PR #1 (`feat/claude-parity`, 2026-12-03)

- Plugin Paseo UtraCode điều phối nhiều agent đa provider (Codex, Claude), thư viện agent/workflow và màn Settings.
- Lưu run workflow, kết quả qua tệp và resume.
- Model mặc định, dự phòng model, allowlist `tools` và fork.
