# UtraCode

Plugin Paseo điều phối nhiều agent theo vai trò (Main → lead → member) cho Codex và Claude. Tài liệu viết bằng tiếng Việt.

## Repo map

| Đường dẫn | Nội dung |
|---|---|
| `index.server.ts`, `server/` | Công cụ (`create_worker`, `run_workflow`…), hook, Worker, runner workflow, lưu run |
| `index.client.tsx`, `client/` | Màn Settings → Plugins → UtraCode (tab Workflows, Agents) |
| `shared/` | Kiểu và hàm dùng chung client/server (profile, prompt, thư viện) |
| `.utracode/agents/`, `.utracode/workflows/`, `.utracode/commands/` | **Nguồn** agent, workflow và slash command đi kèm |
| `scripts/sync-agents.mjs` | Sinh các `*.generated.ts` từ `.utracode/` |
| `test/` | Test `node --test` |
| `docs/` | Tài liệu bền vững (xem bảng chỉ mục) |
| `plans/` | **Tạm**, gitignore: plan và report làm việc. Không dẫn nó như tài liệu |

## Lệnh

```bash
npm install
npm test               # node --test test/*.test.mjs
npm run typecheck      # tự chạy sync:agents (pretypecheck), rồi tsc --noEmit
npm run sync:agents    # sinh lại *.generated.ts
```

Cả `npm test` và `npm run typecheck` phải pass trước khi mở PR.

## Luật quan trọng

- Không sửa tay `*.generated.ts`. Sửa nguồn trong `.utracode/`, chạy `npm run sync:agents`, commit nguồn và tệp sinh cùng nhau. Danh sách tệp sinh: [CONTRIBUTING.md](CONTRIBUTING.md#tệp-sinh-generatedts).
- Test đọc bản generated: sửa `.utracode/` mà quên sync thì test báo lệch.
- Không nới assertion, xoá hay skip test để xanh; expected lấy từ spec hoặc bug report.
- Nhánh `feat/`, `fix/`, `docs/` từ `main`; commit conventional bằng tiếng Việt; gộp bằng PR. Chi tiết: [CONTRIBUTING.md](CONTRIBUTING.md).
- Chỉ push hoặc mở PR khi người dùng yêu cầu rõ.

## Bảng chỉ mục docs

Đọc bảng này trước, rồi mở đúng tài liệu cần. Thêm hoặc xoá doc thì sửa bảng trong cùng commit.

| Doc | What's in it |
|---|---|
| [README.md](README.md) | Giới thiệu, yêu cầu, cấu trúc thư mục, lệnh để bắt đầu |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Thiết lập, tệp sinh, thêm agent/workflow, quy ước nhánh và commit |
| [CHANGELOG.md](CHANGELOG.md) | Thay đổi theo PR đã merge |
| [docs/architecture.md](docs/architecture.md) | Mô hình Worker/tầng, thứ tự nạp repo→host→đi kèm, Settings, project memory, tự chạy tiếp, `create_worker`, provider/model, `tools`, fork, lưu run, resume |
| [docs/bot.md](docs/bot.md) | Bot: màn và sidebar, identity, Bot memory, giao việc sang project khác, giới hạn thật và lời dặn |
| [docs/workflows.md](docs/workflows.md) | Danh sách workflow và script, quy ước brief/handoff/commit, API script, chi tiết từng script |
| [docs/glossary.md](docs/glossary.md) | Định nghĩa Main, Worker, tầng, lead/team, run, writer lease, `[CẦN QUYẾT ĐỊNH]`… |
| [docs/decisions/README.md](docs/decisions/README.md) | Bảng ADR: mỗi quyết định còn hiệu lực, lý do và hệ quả |

## Luật viết docs

- **Integrate, don't append**: sửa vào đúng chỗ của sự kiện đó; không thêm đoạn "cập nhật" ở cuối.
- **One fact, one doc**: mỗi sự kiện ở đúng một tài liệu; chỗ khác chỉ link.
- **Don't document logic**: chỉ ghi lý do, gotcha và ràng buộc liên module; dẫn `tệp:dòng` thay vì dán code. Thông tin cấp code để trong comment.
- Quyết định đổi thì viết lại hoặc xoá doc/ADR cũ (đánh dấu Superseded nếu cần giữ dấu vết), không chồng thêm.
- Quyết định còn hiệu lực trong `plans/` phải sang `docs/decisions/` trước khi đóng plan.
- Mỗi khẳng định về hành vi phải truy được về mã, test hoặc lệnh chạy thật. Giữ file này ≤150 dòng; nếu vượt, tách phần trỏ có điều kiện sang `docs/agents-md-refs/`.
