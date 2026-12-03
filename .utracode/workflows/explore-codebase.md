---
description: "Khảo sát kiến trúc của repo hoặc lần theo luồng xử lý của một tính năng."
agent: explorer
---

# Khảo sát codebase

## Các bước

1. Đọc hướng dẫn của repo, cấu trúc thư mục và manifest cần thiết để xác định dự án, điểm vào và cách chạy.
2. Tìm định nghĩa, call site và test bằng tên tính năng hoặc thuật ngữ của repo. Với monorepo, xác định package tham gia và ranh giới giữa các package.
3. Lần theo một luồng đại diện từ đầu vào đến đầu ra. Ghi nơi dữ liệu được kiểm tra, biến đổi và lưu, nếu có.
4. Đối chiếu luồng với test, cấu hình hoặc ít nhất một call site khác. Ghi rõ các nhánh chưa xác minh.

## Kết luận và bàn giao

### Kết luận

Trả lời trực tiếp câu hỏi của Main và nêu phạm vi đã khảo sát.

### Kết quả

Gửi bản đồ luồng hoặc thành phần, kèm vị trí `tệp:dòng` và lý do mỗi vị trí liên quan.

### Kiểm chứng

Liệt kê bằng chứng đã đối chiếu và câu hỏi còn mở.
