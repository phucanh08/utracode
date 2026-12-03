# P6 — `tools` allowlist giống Claude (D7, D18)

Phụ thuộc: P4, spike S6.

## Spike S6 (chỉ đọc, làm ngay)
Tạo thử agent Claude với `options.tools` hoặc key tương đương, xem có giới hạn thật không. Không dùng `allowedTools` của Claude Agent SDK (đó là tự duyệt quyền → nới quyền). Nếu âm tính (D18): mô phỏng bằng `disallowedTools = built-in Claude − tools`, không đụng công cụ MCP/plugin.

## Hiện trạng
`server/library/agent-file.ts:41-44` biến `tools` thành câu nhắc nối vào prompt lúc parse, không lưu thành field; `serializeAgentFile` mất `tools`.

## Thay đổi
- `tools` thành field thật; thiếu/rỗng = mọi công cụ. Giữ `disallowedTools` song song.
- Ghép câu nhắc vào prompt lúc launch, không lúc parse: `shared/profiles.ts:36-44`, `server/agent-launch.ts`, `server/workflow/agents.ts:136`.
- Claude: chặn thật (theo kết quả S6). Codex: chỉ câu nhắc trong prompt — ghi rõ giới hạn.
- Hook so khớp prompt `index.server.ts:472-480`: giữ tương thích prompt cũ để vẫn nhận ra profile plugin cài trước đây.
- 11 AGENT.md: bỏ `tools: []`; code-reviewer/verifier giữ `tools`, bỏ `disallowedTools` thừa. Cập nhật `agent-template.md` và UI.

## Test
Round-trip `tools` · prompt ghép đúng theo provider · profile cũ vẫn được nhận diện · Claude bị chặn công cụ ngoài allowlist.

## Rủi ro
Đổi vị trí ghép prompt làm lệch dấu hiệu nhận diện profile cũ → test riêng.
