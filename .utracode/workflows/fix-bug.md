---
description: "Chẩn đoán và sửa lỗi có triệu chứng rõ ràng, kèm kiểm tra regression."
agent: bug-fixer
team:
  - agent: explorer
    role: Khoanh vùng code
    when: chưa rõ phần code liên quan đến triệu chứng
  - agent: test-writer
    role: Viết test tái hiện lỗi
    when: cần regression test tái hiện lỗi trước khi sửa
  - agent: code-reviewer
    role: Review bản sửa
    when: bản sửa đã qua kiểm tra và cần review
---

# Sửa lỗi

## Các bước

1. Đối chiếu hành vi kỳ vọng và thực tế, đầu vào và môi trường. Gọi `explorer` khi chưa rõ phần code liên quan.
2. Tái hiện lỗi qua đường vào gần với hành vi người dùng. Dùng test sẵn có hoặc gọi `test-writer` khi cần test mới. Xác nhận test đỏ vì đúng lỗi trước khi sửa. Nếu chưa thể tái hiện, ghi điều kiện còn thiếu và bằng chứng hiện có.
3. Lead xác định nguyên nhân, tự sửa rồi chạy lại để xác nhận test xanh. Chạy thêm các kiểm tra liên quan.
4. Gọi `code-reviewer` khi cần review bản sửa và ghi kết quả kiểm chứng cuối.

## Kết luận và bàn giao

### Kết luận

Nêu lỗi đã được xác minh là đã sửa hay còn cần kiểm chứng.

### Kết quả

Gửi nguyên nhân, tệp thay đổi và tóm tắt bản sửa cho Main.

### Kiểm chứng

Ghi lệnh chạy, kết quả trước và sau nếu có, cùng phần chưa xác minh.
