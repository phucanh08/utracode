---
description: "Chuẩn bị tiêu đề, nội dung và bằng chứng kiểm chứng cho pull request."
agent: pr-writer
team:
  - agent: code-reviewer
    role: Review diff
    when: cần review diff hoặc kiểm tra lại bản sửa lỗi chặn merge
  - agent: bug-fixer
    role: Sửa lỗi chặn merge
    when: reviewer xác định lỗi chặn merge cần sửa
  - agent: test-writer
    role: Bổ sung test
    when: review chỉ ra hành vi chưa được test
---

# Chuẩn bị pull request

## Các bước

1. Xác định nhánh đích và phạm vi diff từ điểm phân nhánh. Đọc diff, commit liên quan và mẫu PR của repo, nếu có.
2. Review diff. Khi cần review chuyên sâu, giao cho `code-reviewer` và yêu cầu bằng chứng cho từng lỗi chặn merge.
3. Giao lỗi chặn merge cho `bug-fixer`, giao hành vi thiếu test cho `test-writer` khi review chỉ ra khoảng trống, rồi nhờ `code-reviewer` kiểm tra lại bản sửa.
4. Dùng diff cuối và kết quả kiểm chứng để soạn tiêu đề, nội dung theo mẫu repo. Ghi tác động cùng thay đổi cấu hình, migration hoặc bước triển khai nếu có.

## Kết luận và bàn giao

### Kết luận

Nêu trạng thái bản nháp hoặc PR đã được tạo hay cập nhật.

### Kết quả

Gửi tiêu đề, nội dung PR, nhánh đích và liên kết PR nếu có cho Main.

### Kiểm chứng

Ghi phạm vi diff đã đối chiếu, kết quả kiểm tra và phần còn thiếu.
