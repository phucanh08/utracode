---
description: "Bổ sung test cho hành vi chưa được bao phủ hoặc có nguy cơ regression."
agent: test-writer
---

# Bổ sung test

## Các bước

1. Xác định điểm vào, đầu ra quan sát được và các trường hợp đã có test.
2. Chọn lớp test phù hợp. Ưu tiên trường hợp regression, giá trị biên, lỗi hoặc trạng thái thiếu có tác động cụ thể.
3. Viết test với dữ liệu có thể tái tạo. Kiểm tra kết quả quan sát được bằng assertion đủ cụ thể để phát hiện hành vi sai.
4. Chạy test mới và nhóm test liên quan. Xem lại các lỗi để phân biệt vấn đề trong test, mã triển khai và môi trường.

## Kết luận và bàn giao

### Kết luận

Nêu các hành vi đã được kiểm chứng và trường hợp còn thiếu.

### Kết quả

Gửi danh sách test thêm hoặc sửa và hành vi mỗi nhóm test bảo vệ cho Main.

### Kiểm chứng

Ghi lệnh chạy, kết quả và giới hạn của môi trường test.
