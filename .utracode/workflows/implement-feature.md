---
description: "Triển khai tính năng mới hoặc thay đổi hành vi có chủ đích, kèm test và review."
agent: implementer
team:
  - agent: explorer
    role: Khảo sát phạm vi thay đổi
    when: chưa rõ điểm vào hoặc thành phần chịu ảnh hưởng
  - agent: planner
    role: Lập kế hoạch triển khai
    when: thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc
  - agent: test-writer
    role: Bổ sung test cho hành vi mới
    when: tiêu chí nghiệm thu cho hành vi mới cần thêm hoặc sửa test
  - agent: code-reviewer
    role: Review diff cuối
    when: bản triển khai và test đã sẵn sàng để review
---

# Triển khai tính năng

## Các bước

1. Chốt yêu cầu, phạm vi và tiêu chí nghiệm thu từ handoff. Hỏi Main nếu điểm chưa rõ có thể làm thay đổi hành vi cần bàn giao.
2. Khảo sát điểm vào, call site, dữ liệu và test liên quan. Gọi `explorer` khi chưa rõ phạm vi ảnh hưởng.
3. Chỉ gọi `planner` khi thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc. Với thay đổi nhỏ, tự xác định các bước triển khai từ kết quả khảo sát.
4. Triển khai từng bước nhỏ. Kiểm tra mỗi bước qua điểm vào phù hợp và giữ tương thích với các hành vi ngoài phạm vi handoff.
5. Gọi `test-writer` để bổ sung test khi hành vi mới chưa được bao phủ. Chạy test theo tiêu chí nghiệm thu và các kiểm tra regression liên quan.
6. Gọi `code-reviewer` để review diff cuối. Reviewer tự gọi `verifier` khi có finding cần kiểm chứng theo quy trình review. Xử lý phát hiện chặn bàn giao, chạy lại kiểm tra liên quan và nhờ reviewer kiểm tra lại phần sửa nếu có.
7. Đối chiếu kết quả với tiêu chí nghiệm thu và bàn giao cho Main.

## Kết luận và bàn giao

### Kết luận

Nêu trạng thái triển khai và tiêu chí nghiệm thu còn vướng, nếu có.

### Kết quả

Liệt kê tệp đã đổi và mô tả hành vi mới hoặc đã thay đổi.

### Kiểm chứng

Ghi lệnh kiểm tra, kết quả test và review, cùng phần chưa kiểm chứng.
