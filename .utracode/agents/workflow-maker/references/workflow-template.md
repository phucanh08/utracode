---
description: "<Loại công việc mà workflow này xử lý>"
# agent: <ID agent đã đăng ký, tùy chọn>
# Thêm team khi workflow có agent làm lead và cần member hỗ trợ.
# team:
#   - agent: <ID member đã đăng ký>
#     role: "<Vai trò ngắn>"
#     when: "<Khi nào gọi member>"
---

# <Tên workflow>

## Hướng dẫn

<Bắt đầu bằng vai trò của agent sẽ chạy workflow. Mô tả cách làm, phạm vi áp dụng và điều kiện cần dừng hoặc báo lại. Nếu phù hợp, nêu khi nào nên chia phần việc độc lập và vai trò nào hỗ trợ.>

<!-- Agent có provider, model và effort mặc định thì create_worker không cần truyền lại; chỉ truyền cho Worker động hoặc khi cần ghi đè. Khi kiểm chứng, ghi đè provider của verifier nếu trùng provider với bên tạo kết quả. Workflow cần Worker con thừa kế hội thoại thì dùng fork (không kèm agent/workflow). -->

## Mức độ nghiêm trọng

<Dùng mục này cho workflow cần phân loại phát hiện. Ví dụ, với code review:>

- **[Critical]** — Mất dữ liệu, sai quyền nghiêm trọng hoặc ngừng hoạt động diện rộng. Chặn merge.
- **[High]** — Sai hành vi quan trọng hoặc regression trong kịch bản có khả năng xảy ra. Chặn merge.
- **[Medium]** — Lỗi cụ thể với ảnh hưởng giới hạn.
- **[Low]** — Vấn đề nhỏ có tác động cụ thể.

## Các bước

1. <Hành động đầu tiên và mục đích của bước.>
2. <Hành động tiếp theo và điều kiện rẽ nhánh, nếu có.>
3. <Cách kiểm chứng và bằng chứng cần ghi lại.>

## Kết luận và bàn giao

<Nêu cách chọn kết luận và người nhận báo cáo. Với code review, ví dụ: yêu cầu sửa nếu có phát hiện chặn merge, ghi chưa đủ bằng chứng nếu còn hành vi quan trọng chưa kiểm chứng, hoặc kết luận không có vấn đề chặn merge trong phạm vi đã review.>

### Kết luận
<Kết luận và lý do.>

### Kết quả
<Sản phẩm hoặc phát hiện cần bàn giao. Với phát hiện review, ghi mức độ, vị trí, điều kiện xảy ra và tác động.>

### Kiểm chứng
<Cách kiểm tra, kết quả và phần chưa kiểm chứng, nếu có.>
