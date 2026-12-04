---
description: "Retrospective hai mode: sprint (metric git, không bịa số) và session (đề xuất cải thiện môi trường của agent, xếp theo mức nghiêm trọng)."
agent: doc-writer
---

# Retro

**Lead: `doc-writer`.** Lý do: kết quả là một báo cáo ghi vào `plans/reports/` và cả hai mode chỉ cần đọc git, log và tệp hướng dẫn; không cần mô hình mạnh hơn. Retro **chỉ đọc nguồn**: không sửa mã, không sửa tệp hướng dẫn, không commit, không push; tệp duy nhất được ghi là báo cáo. Không bịa số: thiếu dữ liệu thì ghi `N/A` và lý do.

Mode lấy từ handoff (`sprint` hoặc `session`); không nêu thì hỏi bằng `[CẦN QUYẾT ĐỊNH]`.

## Mode sprint

Đầu vào: khoảng thời gian (`7d`, `2w`, `1m`, `YYYY-MM-DD:YYYY-MM-DD`; "sprint" thì cần ngày bắt đầu từ Main), tùy chọn so với kỳ liền trước và tách theo tác giả. Mặc định 7 ngày.

1. Quy đổi khoảng thời gian thành `SINCE`/`UNTIL`. Không suy ra được thì hỏi, không đoán.
2. Chạy lệnh git thật và giữ output: số commit và commit theo ngày, LOC thêm/xóa/ròng (`git log --numstat`), hotspot (10 tệp đổi nhiều nhất), phân bố loại commit theo conventional commits, số ngày có commit, số tác giả, tỷ lệ tệp test trong tổng tệp đổi. Lệnh trả rỗng thì ghi `0` hoặc `N/A`.
3. Tính chỉ số dẫn xuất, **ghi công thức**: commit/ngày, ngày hoạt động, churn = (thêm + xóa) / max(ròng, 1), tỷ lệ test. Chỉ số cần `gh` (issue đóng) hoặc `plans/` mà không có thì `N/A`. Plan completion lấy từ checkbox `- [x]` / `- [ ]` của các plan sửa trong kỳ nếu có.
4. Nhận xét có số dẫn chứng: hotspot (tệp xuất hiện trong >30% commit), churn >3 lần ròng, tỷ lệ test thấp, loại commit lệch. 3–5 khuyến nghị cụ thể từ **dữ liệu thực**, không từ cảm tính. Số liệu kể cả `N/A` phải truy được về lệnh đã chạy.
5. Ghi báo cáo `plans/reports/retro-<yymmdd>-<slug>.md` (dưới ~200 dòng): Velocity, Code Health, Commit Distribution, Hotspots, (Per author nếu yêu cầu), Plan, Khuyến nghị, Lệnh đã chạy.

## Mode session

Mục tiêu: đề xuất cải thiện **môi trường** của agent (tệp hướng dẫn, check, công cụ) để các lần sau chạy tốt hơn, không đánh giá con người.

1. Đọc nguồn gốc của phiên Main chỉ định: log phiên, handoff, hội thoại, các commit và `git diff`. Không nêu thì dùng phiên hiện tại (Main đưa tóm tắt hoặc đường dẫn log/commit trong brief). Không có nguồn đọc được thì dừng báo, không suy diễn.
2. Tìm ứng viên cải thiện theo các nhóm; mỗi nhóm chỉ ghi khi có **bằng chứng trong phiên** (trích đoạn hoặc bước cụ thể):
   - **Điều hướng**: mất lâu để tìm đúng tệp, phụ thuộc ẩn giữa các tệp → thêm con trỏ điều hướng (trong `CLAUDE.md`/`AGENTS.md`, chỉ trỏ tới tài liệu).
   - **Automated check**: agent mắc lỗi mà lint/typecheck/test/hook bắt được. Đọc lệnh check hiện có của repo trước (script `lint`/`check`, CI); check đã có nhưng chưa nối hoặc hỏng mới là phát hiện, đừng làm lại. Repo hoàn toàn không có guardrail (không hook, không CI chạy lint/typecheck/test) cũng là phát hiện.
   - **Coding standard**: reviewer không bắt được lỗi. **Phân loại trước**: lỗi *cơ học* (mẫu cú pháp cố định, API bị cấm, hình dạng import, vị trí tệp) → check tất định (rule lint riêng, hook, CI), mặc định xây check thay vì viết rule; lỗi *phán đoán* (nhất quán xuyên tệp, "khớp phong cách xung quanh") → coding standard cho reviewer. Reviewer chịu ít áp lực ngữ cảnh hơn implementer nên áp tiêu chuẩn ở review.
   - **Steering file**: `CLAUDE.md`/`AGENTS.md` quá lớn (kể cả cấp người dùng) → chuyển bớt sang coding standard hoặc check; chỉ giữ con trỏ.
   - **Tool economy**: lệnh/MCP/CLI tốn token (đọc cả tệp lớn, đầu ra dài) → gợi ý thu gọn.
   - **No-op**: chỉ dẫn trong steering file không đổi hành vi của agent → xóa.
   - **Quyền truy cập thông tin**: thiếu thông tin quyết định (log dev server, quyền đọc dịch vụ bên thứ ba) → gợi ý mở đường truy cập.
3. **Xếp theo mức nghiêm trọng** (tác động × tần suất lặp lại): High (lỗi lặp lại hoặc tốn nhiều lượt), Medium, Low. Mỗi đề xuất gồm: nhóm, bằng chứng (trích phiên), thay đổi cụ thể ở tệp nào, cách kiểm tra đã hiệu quả (lỗi cũ bị chặn thế nào).
4. Ghi báo cáo `plans/reports/retro-<yymmdd>-session-<slug>.md`. Trình bày đề xuất cho Main; **không tự áp dụng**. Áp dụng là việc riêng, do người dùng chọn đề xuất.

## Kết luận và bàn giao

Handoff 6 ô; Candidate là SHA nếu brief cho commit báo cáo, nếu không là "không có commit".

### Kết luận

Mode đã chạy và ba điểm đáng chú ý nhất (sprint: số liệu nổi bật; session: đề xuất High).

### Kết quả

Đường dẫn báo cáo và tóm tắt: bảng metric (sprint) hoặc danh sách đề xuất xếp mức nghiêm trọng (session).

### Kiểm chứng

Lệnh git/`gh` đã chạy kèm output (sprint) hoặc đoạn nguồn đã đọc (session); ô `N/A` kèm lý do; xác nhận chỉ có báo cáo bị ghi (`git status`).
