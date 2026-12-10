# Thuật ngữ

Mỗi mục một dòng định nghĩa; chi tiết nằm ở tài liệu được trỏ tới.

| Thuật ngữ | Nghĩa |
|---|---|
| **Main** | Agent phiên chính nói chuyện với người dùng; giao việc cho Worker, kiểm candidate và là bên chấp nhận kết quả. Hướng dẫn Main nằm ở `mainInstructions` trong `index.server.ts`. |
| **Worker** | Agent tạo qua `create_worker` từ một định nghĩa agent. Xem [architecture.md](architecture.md#tạo-worker). |
| **Tầng** | Số tầng ủy quyền của Worker, lưu trong metadata (tối đa 3, `maxWorkerDepth` ở `shared/profiles.ts`). Tầng 3 không tạo Worker con; `allowSubWorkers: false` cũng chặn ([ADR-0018](decisions/0018-allow-sub-workers.md)). |
| **lead / team / member** | `agent` trong frontmatter workflow là lead; `team` là roster member lead được gọi. Mô hình Main → lead → member → trợ lý. |
| **Slash command** | Lệnh gõ trong composer, định nghĩa bằng `.utracode/commands/<name>.md`; gửi prompt cho Main hoặc tạo Main mới. Xem [architecture.md](architecture.md#slash-command). |
| **Workflow hướng dẫn** | `.utracode/workflows/<id>.md`: văn bản Main hoặc Worker đọc và làm theo. |
| **Workflow script** | `.utracode/workflows/<id>.workflow.js`: mã chạy trong sandbox bằng `run_workflow`, điều phối nhiều `agent()`. Xem [workflows.md](workflows.md#workflow-script). |
| **Run** | Một lần chạy workflow script, lưu bền trên đĩa, resume được. Xem [architecture.md](architecture.md#lưu-run-kết-quả-và-resume). |
| **Brief** | Handoff Main giao Worker: Objective, Premise, Owned scope, Excluded, Authority, Concurrency, Verification, Handoff contract. |
| **Handoff 6 ô** | Outcome, Candidate, Scope, Verification, Unknown/risk, Ownership. Worker chỉ đọc bỏ Candidate. |
| **Premise** | Phần brief tách ràng buộc có nguồn (không chất vấn) khỏi lựa chọn đang dùng (được chất vấn). [ADR-0015](decisions/0015-premise-va-mac-dinh-tu-chon.md). |
| **Writer lease** | Mỗi checkout chỉ một writer tại một thời điểm; Main chỉ giao một writer mỗi checkout. |
| **Candidate** | Kết quả writer bàn giao dưới dạng `base..head` (SHA) để Main kiểm. |
| **Proof L1–L3** | Mức bằng chứng của writer: RED→GREEN (L2), thêm MUTATE→RED→RESTORE→GREEN (L3) cho auth, tiền, state machine, security. Chi tiết ở `writer-rules.md`. |
| **Evidence label** | Local / Upstream / Docs (kèm version) / Inference; Unknown là kết quả hợp lệ. |
| **`[CẦN QUYẾT ĐỊNH]`** | Khối cuối lượt báo Main cần người dùng quyết định; script dùng `status: "needs_decision"`. [ADR-0009](decisions/0009-can-quyet-dinh-khong-chan-cho.md). |
| **Reference của agent** | Tệp trong `.utracode/agents/<id>/references/`, đọc theo yêu cầu qua `read_agent_reference`. [ADR-0008](decisions/0008-agent-references.md). |
| **Provider tạm tắt** | `disabledProviders` trong cài đặt plugin. [ADR-0013](decisions/0013-provider-tam-tat.md). |
| **Bot** | Trợ lý cá nhân của host: agent có ID do `bot.open` ghi vào danh sách `botAgents`, không có agent cha, sống trong `plugin-data/utracode/bot`. Xem [bot.md](bot.md). |
| **Project memory** | `.utracode/memory/` ở root checkout: ghi chú và topic mọi agent của project cùng đọc qua prompt và tool `*_project_memory`. Xem [architecture.md](architecture.md#project-memory). |
| **Tự chạy tiếp** | Plugin nhắn Main hoặc Bot làm tiếp sau khi lượt dừng vì hết giới hạn sử dụng hoặc API lỗi tạm thời. Xem [architecture.md](architecture.md#tự-chạy-tiếp). |
| **ADR** | Bản ghi một quyết định kiến trúc còn hiệu lực, ở [decisions/](decisions/README.md). |
