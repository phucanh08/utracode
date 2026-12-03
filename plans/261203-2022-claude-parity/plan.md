# Plan: UtraCode học theo Claude Code (workflow + agent)

- Ngày: 2026-12-03 · Nhánh: main (dựa trên working tree chưa commit: library/settings mới)
- Trạng thái: **chờ duyệt** — chưa code
- Kiểm chứng mỗi phase: `npm run typecheck` (tự chạy `sync:agents`) + `npm test`

## Quyết định đã chốt

| # | Nội dung | Quyết định |
|---|---|---|
| D1 | Kết quả workflow trả Main | Ghi file giống Claude: bỏ cắt 6.000 ký tự, Main nhận preview + đường dẫn. Thêm tool `read_workflow_result` làm kênh dự phòng (tránh hỏi quyền đọc ngoài workspace) |
| D2 | Workflow `.md` + WorkFlow Maker | Giữ nguyên |
| D3 | Tự điều phối | Giữ nguyên (không opt-in) |
| D4 | Resume | Thêm `resumeFromRunId` |
| D5 | Model mặc định trong AGENT.md | Thêm `provider`/`model`/`effort` tuỳ chọn. Có thì dùng, trừ khi người dùng yêu cầu model cụ thể hoặc tự chọn |
| D6 | Model mặc định không có / bị limit | Tự chọn model khác |
| D7 | Công cụ agent | `tools` allowlist giống Claude, giữ `disallowedTools` song song |
| D8 | Mode | Giữ như hiện tại |
| D9 | Fork | Thêm `fork` cho `create_worker` |
| D10 | Dọn run cũ | 7 ngày / tối đa 50 run / tổng ≤ 200 MiB, không xoá run đang chạy |
| D11 | Ai được resume | Người tạo run và tổ tiên của nó (Main resume được run của Worker) |
| D12 | Run cũ còn chạy khi resume | Tự abort run cũ, chờ dừng hẳn rồi resume |
| D13 | Cache key resume | hash(prompt, opts) + hash định nghĩa agent (sửa AGENT.md → bước đó chạy lại) |
| D14 | Model mặc định 11 agent đi kèm | explorer: claude/haiku low · verifier: codex/gpt-6.2-sol medium · code-reviewer, planner: claude/opus high · còn lại: claude/sonnet medium |
| D15 | `create_worker` bị rate limit lúc chạy | Chỉ báo Main kèm gợi ý model, không tự tạo lại |
| D16 | Field `fallback:` | Chưa thêm |
| D17 | Fork khác provider | Cho phép (context là văn bản). Không kèm `agent`/`workflow` |
| D18 | Spike S6 âm tính | Chấp nhận mô phỏng allowlist trên Claude bằng `disallowedTools` = built-in − `tools` |
| D19 | Cách áp `tools` trên Claude (Main chốt sau S6) | Truyền cả `options.tools` lẫn `disallowedTools` = built-in − `tools`, không phụ thuộc Paseo có chuyển `tools` hay không |
| D20 | Fork khác provider (Main chốt sau P7) | Mặc định kế thừa provider agent gọi; chỉ sang provider khác khi truyền rõ. Chưa lọc nội dung — ghi rủi ro trong tài liệu |

> Ghi chú D19: smoke test trên Paseo 0.18.2 cho thấy Paseo từ chối `providerOptions.tools` (`Invalid providerOptions for 'claude': providerOptions: Unrecognized key: "tools"`). Chỉ dùng `disallowedTools` = built-in − `tools` − ToolSearch ∪ `disallowedTools`, không gửi `tools` (áp dụng dự phòng D18).

## Phase và thứ tự

| Phase | File | Phụ thuộc | Nhánh |
|---|---|---|---|
| [P1 Lưu run trên đĩa](phase-01-run-store.md) | run-store mới, files.ts, index.server.ts | — | Workflow |
| [P2 Kết quả đầy đủ qua file](phase-02-full-result.md) | runner.ts, sandbox-child.cjs, tool mới | P1 | Workflow |
| [P3 Resume](phase-03-resume.md) | tool.ts, agents.ts | P1, P2, P5 | Workflow |
| [P4 Model mặc định trong AGENT.md](phase-04-agent-defaults.md) | agent-file.ts, sync-agents.mjs, library.ts, UI | — | Agent |
| [P5 Model dự phòng](phase-05-model-fallback.md) | worker-model.ts, agents.ts | P4 | Agent |
| [P6 `tools` allowlist](phase-06-tools-allowlist.md) | profiles.ts, agent-launch.ts, 11 AGENT.md | P4, spike S6 | Agent |
| [P7 Fork](phase-07-fork.md) | fork-context mới, index.server.ts | P4 | Agent |
| [P8 Tài liệu & prompt](phase-08-docs.md) | OVERVIEW.md, profiles.ts, index.server.ts | tất cả | — |

Song song: nhánh Workflow (P1 → P2) và nhánh Agent (P4 → P5 → P7 → P6) chạy song song; spike S6 (chỉ đọc) chạy ngay. P3 làm sau P5 vì cùng sửa `agents.ts`. P8 cuối.

### Vùng file chồng lấn (một writer tại một thời điểm)

- `index.server.ts`: P1, P2, P4, P5, P6, P7, P8
- `server/workflow/agents.ts`: P4 → P5 → P6 → P3
- `server/library/agent-file.ts`, `scripts/sync-agents.mjs`, `shared/library.ts`, `client/agents-settings.tsx`: P4 → P6
- `shared/profiles.ts`: P4/P5, P6, P8

## Bằng chứng SDK Paseo 0.18.2

Lưu ý: bằng chứng này Worker thu được bằng cách lách hook `scout-block` (chặn `node_modules`) — chưa được người dùng cho phép. Cần kiểm lại hợp lệ trước khi làm P6/P7.

- Fork: `buildAgentForkContext` ở `@getpaseo/client` `daemon-client-core.d.ts:1104`; **không có trên `PaseoApi`** (`@getpaseo/plugin` `server/agent-tools.d.ts:4-8`). Plugin dùng được `attachments` (`client` `index.d.ts:205`) với text attachment `contextKind` (`protocol` `messages.d.ts:1260-1262`).
- allowedTools: **không tìm thấy**. Có `disallowedTools` cấp host (`protocol` `provider-config.d.ts`), `toolPolicy.preapproved` (duyệt quyền MCP, không phải giới hạn).
- Quota: `providers.listUsage`, `listAvailable` (`client` `index.d.ts:461-471`).

## Smoke test trên host (sau khi xong)

review-verify với diff lớn · resume sau khi sửa một bước · agent có model mặc định không tồn tại · fork từ Main.

## Câu hỏi còn mở

- Cho phép đọc `node_modules` (thêm `!node_modules` vào `.alpignore`) để kiểm lại bằng chứng SDK, hay giữ hook?
