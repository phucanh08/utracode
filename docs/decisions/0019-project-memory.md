# 0019. Project memory ở root checkout, mục lục do plugin sinh

**Status:** Accepted

## Context

Mọi agent của project, mọi provider cần cùng một chỗ nhớ quyết định và cạm bẫy giữa các phiên. Auto memory của Claude Code chỉ Claude đọc; Alp đã có project memory trong `.alp/memory` (Alp `docs/project-memory.md`) nhưng để agent tự sửa `MEMORY.md`, dễ ghi đè nhau khi nhiều Worker chạy song song.

## Decision

- Memory ở `.utracode/memory/` của root checkout, định dạng topic giống Alp (header `name`/`description`/`metadata`), không vào git (`.gitignore` chứa `*` trong thư mục).
- Plugin tự sinh khối mục lục trong `MEMORY.md` sau mỗi lần ghi/xoá topic, tuần tự theo thư mục; agent chỉ viết phần ghi chú.
- Mọi agent tương tác có workspace nhận memory, trừ agent nền. Mọi agent được ghi.
- Ghi qua tool của plugin (chạy trong daemon), không qua công cụ tệp của agent.
- Bật mặc định, tắt theo host bằng `projectMemory: false`.

Chi tiết: [architecture.md](../architecture.md#project-memory).

## Consequences

- Codex và Claude, Main và Worker cùng đọc một memory; header vào prompt, thân đọc khi cần nên prompt tăng ít.
- Memory không đồng bộ giữa các máy và mất khi xoá clone.
- Nội dung memory vào system prompt: agent bị chèn lệnh có thể để lại chỉ dẫn cho agent sau. Prompt dặn coi memory là dữ liệu; không loại bỏ hẳn rủi ro.
- Khoá ghi chỉ trong một tiến trình daemon; hai daemon dùng chung một checkout vẫn có thể ghi đè mục lục (mục lục tự sửa ở lần ghi sau).

## Nguồn

Plan `plans/261208-0820-bot-memory` (D2–D6). Mã: `server/memory/store.ts`, `server/memory/index.ts`, hook `agent.open.before` trong `index.server.ts`. Test: `test/memory.test.mjs`.
