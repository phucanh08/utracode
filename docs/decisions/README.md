# Quyết định kiến trúc (ADR)

Mỗi tệp ghi một quyết định **còn hiệu lực**: Context, Decision, Consequences, Status. Quyết định đổi thì viết lại tệp (hoặc đánh dấu Superseded và trỏ bản thay), không thêm đoạn ở cuối. Kế hoạch trong `plans/` là tạm; quyết định bền vững sống ở đây.

| ADR | Status | Job |
|---|---|---|
| [0001](0001-workflow-result-file.md) | Accepted | Giao kết quả đầy đủ cho Main mà không cắt cụt và không bắt Main xin quyền đọc ngoài workspace. |
| [0002](0002-resume.md) | Accepted | Run dài lỗi giữa chừng hoặc script cần sửa một bước thì chạy lại toàn bộ rất tốn token. |
| [0003](0003-run-cleanup.md) | Accepted | Run lưu bền trên đĩa sẽ phình mãi nếu không dọn. |
| [0004](0004-agent-default-model.md) | Accepted | Mỗi lần giao việc không nên phải chọn lại model; chi phí cần theo độ khó. |
| [0005](0005-model-fallback.md) | Accepted | Model mặc định có thể không tồn tại, provider không khả dụng hoặc hết quota. |
| [0006](0006-tools-allowlist.md) | Accepted | Cần giới hạn công cụ cho agent chỉ đọc, nhưng Paseo 0.18.2 không có cơ chế allowlist thật. |
| [0007](0007-fork.md) | Accepted | Worker con đôi khi cần hội thoại gần nhất của agent gọi. |
| [0008](0008-agent-references.md) | Accepted | Tài liệu tra cứu dài của agent không nên nằm sẵn trong system prompt. |
| [0009](0009-can-quyet-dinh-khong-chan-cho.md) | Accepted | Worker và script không hỏi được người dùng trực tiếp, nhưng đôi khi cần quyết định. |
| [0010](0010-review-theo-commit.md) | Accepted | Review working tree trộn thay đổi chưa commit và không tái lập được. |
| [0011](0011-worker-commit-push-theo-brief.md) | Accepted | Writer cần commit để reviewer có SHA, nhưng đẩy mã ra ngoài là hành động khó hoàn tác. |
| [0012](0012-optimize-metric-restore.md) | Accepted | Vòng tối ưu ghi vào repo; discard bằng `git revert` làm bẩn lịch sử. |
| [0013](0013-provider-tam-tat.md) | Accepted | Một provider có thể bị người dùng tắt hoặc hết quota trong lúc cần kiểm chứng chéo. |
| [0014](0014-viec-nho-khong-dung-workflow.md) | Accepted | Dựng WorkFlow Maker và clarify-task cho việc một lệnh tốn hơn chính việc đó. |
| [0015](0015-premise-va-mac-dinh-tu-chon.md) | Accepted | Đề bài nêu sẵn cách làm bị coi là bắt buộc dù có thể chỉ là một lựa chọn; người dùng không thấy Main tự quyết gì. |
| [0016](0016-plan-khoa-contract.md) | Accepted | Plan ghi path và tên hàm bị reviewer coi như hợp đồng, phạt writer làm tốt hơn. |
| [0017](0017-outcome-probe.md) | Accepted | Test xanh chưa chứng minh outcome người dùng cần; writer cần đường phản bác thay vì âm thầm bỏ qua finding. |
| [0018](0018-allow-sub-workers.md) | Accepted | Lời dặn trong prompt không ngăn được Worker tạo Worker con. |
| [0019](0019-project-memory.md) | Accepted | Mọi agent của project, mọi provider cần cùng một chỗ nhớ quyết định và cạm bẫy giữa các phiên. |
| [0020](0020-bot.md) | Accepted | Người dùng muốn một trợ lý nhớ mình và theo dõi, giao việc cho mọi project mà không tự điều phối từng phiên. |
| [0021](0021-tu-chay-tiep.md) | Accepted | Main và Bot dừng giữa chừng khi hết giới hạn hoặc API lỗi, và người dùng phải canh giờ để nhắn làm tiếp. |
