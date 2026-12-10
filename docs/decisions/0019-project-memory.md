# 0019. Project memory ở root checkout, mục lục do plugin sinh

**Status:** Accepted

## Context

Mọi agent của project, mọi provider cần cùng một chỗ nhớ quyết định và cạm bẫy giữa các phiên. Auto memory của Claude Code chỉ Claude đọc; Alp đã có project memory trong `.alp/memory` (Alp `docs/project-memory.md`) nhưng để agent tự sửa `MEMORY.md`, dễ ghi đè nhau khi nhiều Worker chạy song song.

## Decision

- Memory ở `.utracode/memory/` của root checkout, định dạng topic giống Alp (header `name`/`description`/`metadata`), mặc định không vào git (lần ghi đầu tạo `.gitignore` chứa `*` trong thư mục; tệp có sẵn được giữ nguyên).
- Plugin tự sinh khối mục lục trong `MEMORY.md` sau mỗi lần ghi/xoá topic, tuần tự theo thư mục; agent chỉ viết phần ghi chú.
- Mọi agent tương tác có workspace nhận memory, trừ agent nền (gồm bước `agent()` của workflow script). Mọi agent được ghi. Thư mục của Bot là ngoại lệ: chỉ Bot nhận memory ở đó ([ADR-0020](0020-bot.md)).
- Ghi qua tool của plugin (chạy trong daemon), không qua công cụ tệp của agent.
- Bật mặc định, tắt theo host bằng `projectMemory: false`.

Chi tiết: [architecture.md](../architecture.md#project-memory).

## Consequences

- Codex và Claude, Main và Worker cùng đọc một memory; header vào prompt, thân đọc khi cần nên prompt tăng ít.
- Memory không đồng bộ giữa các máy và mất khi xoá clone.
- Nội dung memory vào system prompt: agent bị chèn lệnh có thể để lại chỉ dẫn cho agent sau. Prompt dặn coi memory là dữ liệu; không loại bỏ hẳn rủi ro.
- Kiểm symlink rồi mới đọc/ghi theo đường dẫn: tiến trình khác thay thư mục cha đúng giữa hai bước có thể làm daemon ghi ra ngoài project. Tiến trình đó đã phải có quyền ghi vào repo; muốn chặn hẳn phải chuyển I/O sang directory handle hoặc kho do daemon giữ riêng.
- Khoá ghi chỉ trong một tiến trình daemon; hai daemon dùng chung một checkout vẫn có thể ghi đè mục lục (mục lục tự sửa ở lần ghi sau).

## Nguồn

Plan `plans/261208-0820-bot-memory` (D2–D6). Mã: `server/memory/store.ts`, `server/memory/index.ts`, hook `agent.open.before` trong `index.server.ts`. Test: `test/memory.test.mjs`.
