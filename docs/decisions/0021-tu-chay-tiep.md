# 0021. Plugin tự nhắn Main và Bot làm tiếp, phân loại lỗi theo câu chữ

**Status:** Accepted

## Context

Main và Bot dừng giữa chừng khi hết giới hạn 5 giờ, giới hạn tuần hoặc API lỗi, và người dùng phải canh giờ để nhắn làm tiếp. Lượt do schedule khởi động đúng lúc đó thì mất hẳn. Alp làm việc này trong daemon (Alp `docs/agent-lifecycle.md`, mục "Continuing after a usage limit"), nơi adapter của provider báo rõ loại lỗi. Plugin Paseo chỉ nhận câu lỗi qua hook `agent.turn.after`, không có API schedule, và không biết ai gửi một prompt cho tới khi đọc timeline.

## Decision

- Phân loại theo câu lỗi; câu không nhận ra thì không tự chạy tiếp. Nhắn nhầm vào lỗi xác thực hay hết tiền tệ hơn là bỏ sót một câu mới.
- Chỉ Main và Bot. Worker để agent đã tạo ra nó quyết định, vì agent đó có thể đã đổi model hoặc giao lại việc.
- Heartbeat hoặc tin Worker chạy xong không kết thúc chờ. Heartbeat vài phút một lần dễ rơi vào phút giữa giờ mở lại và giờ tiếp tục, và sẽ xoá mất việc dở. Đổi lại, đôi khi agent nhận một tin thừa và trả lời là đã xong.
- Gửi qua hàng đợi của daemon với ID cố định thay vì ngắt lượt, để tin của người dùng đến cùng lúc luôn đi trước.
- Schedule: gửi vào agent cũ khi thư mục còn, vì nó giữ phần đã làm; `run-once` chỉ khi worktree đã mất. Mỗi schedule một bản ghi, để schedule mỗi giờ không chạy bù năm lần cùng một prompt sau giới hạn 5 giờ.
- Bật mặc định, tắt theo host bằng `autoResume: false`.

Chi tiết: [architecture.md](../architecture.md#tự-chạy-tiếp).

## Consequences

- Provider đổi câu lỗi thì agent không tự chạy tiếp cho tới khi thêm câu mới vào `classify.ts` cùng test.
- Agent gọi được tool rồi lần nào cũng gặp lỗi 5xx trong vòng 10 phút vẫn bị tính là một lần hụt, nên thời gian chờ giãn dần và dừng sau 12 lần thay vì gọi lại mỗi phút mãi.
- Run schedule bị bỏ vì trùng schedule không chạy bù riêng.
- Người dùng archive agent của schedule có `archiveOnFinish: false` trong 5 phút sau lượt lỗi thì agent vẫn được chạy tiếp.

## Nguồn

Yêu cầu của người dùng ngày 2026-12-10. Hành vi daemon đọc từ Paseo 0.20.3. Mã: `server/auto-resume/`, `index.server.ts`, `client/auto-resume-settings.tsx`. Test: `test/auto-resume.test.mjs`.
