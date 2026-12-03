# UtraCode

UtraCode cung cấp các profile agent theo vai trò cho Paseo.

- **Worker** là mẫu vai trò dùng khi tạo agent động qua `create_worker`. Worker tầng 1 và 2 có thể dùng công cụ `create_worker` để tạo Worker con trong cùng workspace. Worker tầng 3 trực tiếp xử lý phần việc.
- **WorkFlow Maker** ưu tiên thư mục workflow theo quy ước của kho mã, mặc định là `.utracode/workflows/`. Khi repo chưa có workflow phù hợp, agent có thể đọc bộ workflow đi kèm plugin qua `read_workflow` và trả tham chiếu cho Main.

Khi được giao tìm hoặc tạo workflow, Main dùng `create_workflow_maker` để khởi chạy một agent con hiển thị trong cùng workspace và nhận kết quả từ agent đó.

Workflow có thể khai báo `agent` làm lead và `team` làm roster member. Lead nhận roster trong handoff và gọi member khi cần theo mô hình Main → lead → member → trợ lý của member. Các workflow mặc định có team là `implement-feature`, `prepare-pull-request`, `fix-bug` và `code-review`. `implement-feature` dùng để triển khai tính năng mới hoặc thay đổi hành vi có chủ đích. `code-review` gửi một batch finding từ Medium trở lên cho verifier dùng provider khác với reviewer.

Mở **Settings → Plugins → UtraCode**, chọn **Cập nhật profile**, rồi chọn profile trong mục **Profiles** của bộ chọn model khi tạo agent. Thao tác này cài các profile chuyên trách và gỡ các profile cũ `worker`, `utracode-worker` và `utracode-lead`. Agent chuyên trách tạo từ UI bắt đầu ở tầng 1.

Plugin yêu cầu Paseo 0.18.2 trở lên và Codex có quyền dùng GPT-6.2-Sol. Số tầng được lưu trong metadata của Worker và được kiểm tra khi dùng `create_worker`. Các agent Paseo thông thường không có metadata tầng.

## Tạo Worker

Gọi `create_worker` với `title`, `task` và tùy chọn `workflow`, `agent`, `provider`, `model`, `effort`. Plugin ưu tiên agent chuyên trách trong tham số `agent`, rồi đến `agent:` của workflow. Với agent chuyên trách, plugin dùng cấu hình của profile và bỏ qua ba tham số chọn model.

Worker động yêu cầu `provider` và `model` để caller chọn mức phù hợp với phần việc. Ưu tiên mức rẻ nhất đủ dùng và dùng provider khác agent tạo kết quả khi kiểm chứng. Plugin tra danh sách model và effort trên host, lưu cache 5 phút và trả các lựa chọn hợp lệ nếu đầu vào sai. Khi bỏ trống `effort`, model phải hỗ trợ `medium`. Mode của Worker động là `auto-review` cho Codex và `auto` cho Claude. Tiêu đề Worker động hiển thị model đã chọn.

Mỗi tin `[UtraCode]` có `messageId` và được ghi vào metadata của agent nhận trước khi xếp hàng. Lead chỉ báo hoàn thành khi các member đã gửi kết quả, các run đã dừng và timeline xác nhận mọi tin đang chờ thuộc lượt đã kết thúc. Danh sách tin đang chờ được khôi phục sau khi reload plugin.

## Workflow script

Main và Worker tầng 1 dùng `run_workflow` khi có script workflow phù hợp. Chọn `name` để tìm `.utracode/workflows/<name>.workflow.js` trong thư mục làm việc hoặc dùng tên đi kèm `utracode:review-verify`. Có thể truyền `scriptPath`, `args` dạng JSON và `budget.maxTokens`. Plugin trả `runId` ngay sau khi nạp script, rồi gửi kết quả về agent gọi qua tin `[UtraCode]`.

Đặt `export const meta = { name, description, phases: [{ title, detail }] }` ở đầu script. `detail` là tùy chọn. Script hỗ trợ `await` và `return` ở cấp cao nhất, cùng các hàm `agent(prompt, { label, phase, schema, agentType, model, effort, timeoutMs })`, `parallel(thunks)`, `pipeline(items, ...stages)`, `phase(title)`, `log(msg)`, `budget.spent()` và `budget.remaining()`. Mỗi item đi qua các stage của `pipeline` ở tốc độ riêng. Một stage nhận `(prev, item, index)` với `prev` ban đầu là item. Lỗi của một item hay một thunk cho kết quả `null`.

Mỗi run có tối đa 4 agent đồng thời, 50 lượt khởi tạo agent và mặc định 2 triệu token. Ngân sách được kiểm tra theo mức dùng của các lượt đã kết thúc. Một run tối đa 30 phút và mỗi agent mặc định có tối đa 10 phút. Workflow `utracode:review-verify` nhận `args.scope` nếu cần chỉ rõ phạm vi diff, rồi chuyển cả batch finding từ Medium trở lên sang verifier.

Trạng thái run nằm trong bộ nhớ của plugin. Khi plugin hoặc daemon dừng, các run đang chạy bị hủy và cần được gọi lại.
