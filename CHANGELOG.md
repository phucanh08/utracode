# Changelog

Theo [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Bản phát hành là GitHub release theo tag (`v0.1.0` ở `f61d90b`, `v0.2.0`, `v0.2.1` ở nhánh `feat/bot-memory`, `v0.3.0` ở nhánh `feat/auto-resume`, `v0.4.0` ở nhánh `feat/model-moi-nhat`; `v0.2.0` không mở được Bot, dùng `v0.2.1`); `package.json` vẫn ở `0.0.0`. Các thay đổi gom theo pull request đã merge vào `main`. Nội dung tóm từ `git log`.

## [Unreleased]

### Changed — `feat/model-moi-nhat` (release `v0.4.0`, 2026-12-29)

- Agent đi kèm, mẫu agent, mẫu script trong Settings, bảng chọn model, slash command và Bot dùng **tên dòng** (`opus`, `sonnet`, `haiku`, `astra`, `sol`) thay cho ID có phiên bản, nên luôn chạy bản mới nhất trên host. ID đầy đủ vẫn được giữ nguyên để ghim một phiên bản.
- Khi tự chuyển provider hoặc chọn model dự phòng, plugin lấy bản mới nhất cùng dòng với model mặc định của host thay vì đúng model mặc định đó.
- Verifier chạy cùng provider vì provider kia không khả dụng hoặc hết quota cũng chọn model khác bên tạo kết quả khi còn lựa chọn (trước đây chỉ khi provider kia bị tắt).
- Slash command và Bot báo lỗi, không tạo agent, khi không lấy được danh sách model.

### Fixed — `feat/model-moi-nhat` (release `v0.4.0`, 2026-12-29)

- Dừng hoặc nạp lại plugin ngay sau khi một lượt dính limit không còn làm mất bản ghi chờ chạy tiếp: cleanup chờ ghi xong `auto-resume.json`.

### Added — `feat/auto-resume` (release `v0.3.0`, 2026-12-10)

- Main và Bot tự chạy tiếp sau khi lượt dừng vì hết giới hạn 5 giờ, giới hạn tuần hoặc API lỗi tạm thời, gồm cả lượt do heartbeat và schedule khởi động. Tab **Tự chạy tiếp** trong Settings có công tắc (bật mặc định) và danh sách agent đang chờ.

### Fixed — `feat/auto-resume`

- Worker Claude dính câu "You've hit your 5-hour limit" nay được gợi ý model dự phòng như các lỗi quota khác.

### Added — `feat/bot-memory` (release `v0.2.1`, 2026-12-08)

- `scripts/install.sh` và `scripts/install.ps1` (trước chỉ có trên release) nay nằm trong repo.
- Bot: bấm dòng **Bot** trên sidebar mở thẳng chat với Bot; nút cuối dòng mở trang Bot (chào và gợi ý **Thử nhắn**, không bắt nhập tên; Bot lưu tên/emoji qua `set_bot_profile` khi người dùng nói trong chat; chat, bắt đầu lại giữ memory, danh sách Cần bạn và Worker của Bot); Bot là Main đặc biệt có Bot memory riêng; mọi tool của Bot hỏi quyền theo mode (Paseo 0.19.x không cho plugin duyệt sẵn tool của server `paseo`).
- `create_worker` nhận `workspaceId` (chỉ Bot) để giao việc cho Worker UtraCode ở project khác trên cùng host.
- Project memory: `.utracode/memory/` ở root checkout, mọi agent tương tác có workspace nhận ghi chú và header topic trong prompt, đọc/ghi qua `list/read/write/delete_project_memory`; plugin tự sinh mục lục trong `MEMORY.md`; tab **Memory** trong Settings để bật/tắt cho host và sửa ghi chú, topic của từng project.

### Fixed — `fix/release-build`

- Release `v0.1.0` cài xong nhưng plugin không load (`The argument 'filename' must be ... Received undefined`): zip cũ build bằng bun, chứa `createRequire(import.meta.url)`. Thêm `npm run build:release` (esbuild, chặn bundle dùng `import.meta`) và build lại `utracode.zip`.
- `install.sh` chạy lại được: bản do script cài thì gỡ rồi cài lại; plugin `utracode` cài từ nguồn khác (vd. repo) thì dừng và hướng dẫn gỡ thay vì báo lỗi trùng ID của Paseo.

### Added — `/docs-migrate`

- Mode `migrate` của `update-documentation` và slash command `/docs-migrate`: chuyển docs repo cũ sang bộ khung AGENTS.md/CLAUDE.md/docs/decisions qua bảng ánh xạ cũ→mới; xoá hoặc gộp tệp cũ chỉ sau `[CẦN QUYẾT ĐỊNH]`.

### Added — `feat/docs-slash-commands` (2026-12-04)

- Slash command `/docs-init` và `/docs-update` trong composer: gửi cho agent hiện tại prompt giao Worker chạy `update-documentation` mode init/update; logic chọn nhánh ở `shared/commands.ts` có test.
- Hai lệnh dùng được trong chat mới: đăng ký `context: "workspace"`; chat mới tạo agent Main mới trong workspace và mở tab, chat có agent gửi cho agent đó.

### Added — slash command theo tệp

- `.utracode/commands/<name>.md` (frontmatter `description`, `argumentHint`, `argumentDefault`, `title`; `$ARGUMENTS` trong prompt mẫu), đóng gói qua `sync:agents` thành `shared/commands.generated.ts`; `/docs-init` và `/docs-update` chuyển sang hai tệp này (lời văn dòng phạm vi đổi nhẹ khi không có args).

### Changed — `feat/docs-slash-commands`

- Yêu cầu Paseo `>=0.19.0` (cần `workspaceLayout` để biết agent đang focus); devDependency `@getpaseo/plugin` 0.19.1.

### Added — `docs/agents-md-architecture` (2026-12-04)

- `AGENTS.md` (mục lục docs và luật viết docs), `CLAUDE.md` chỉ trỏ `@AGENTS.md`; `docs/architecture.md`, `docs/workflows.md`, `docs/glossary.md`; `docs/decisions/` với 18 ADR.
- `update-documentation` mode init dựng bộ khung AGENTS.md/CLAUDE.md/docs/decisions khi repo chưa có quy ước docs; mode update áp luật viết docs và giữ bảng chỉ mục.
- `implement-feature`, `ship-pr`, `plan-changes`: trước khi đóng plan, quyết định còn hiệu lực sang `docs/decisions`, sửa doc sai theo integrate-don't-append.

### Changed — `docs/agents-md-architecture`

- Xoá `OVERVIEW.md` (tách sang `docs/`); `package.json` `files` liệt kê `docs/` thay `OVERVIEW.md`.
- `plans/` là tạm và bị gitignore; `plans/261203-2022-claude-parity` bỏ khỏi index.
- `research`, `retro`, `explore-codebase`, `clarify-task`, `brainstorm`, `commit-changes`, `ship-pr` và các script đọc `AGENTS.md` trước (`CLAUDE.md` là fallback).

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
