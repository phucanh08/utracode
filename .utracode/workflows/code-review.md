---
description: "Rà soát diff trước khi merge, tập trung vào lỗi hành vi, regression và bằng chứng từ test."
agent: code-reviewer
team:
  - agent: explorer
    role: Scout tìm call site và lần theo luồng dữ liệu
    when: phạm vi review rộng và cần khảo sát các luồng liên quan
  - agent: verifier
    role: Thử refute các finding của reviewer
    when: lead đã gom toàn bộ finding Critical, High và Medium vào một batch
---

# Code review

## Mức độ nghiêm trọng

- **[Critical]** — Có đường dẫn thực tế tới mất dữ liệu, sai quyền truy cập nghiêm trọng hoặc ngừng hoạt động diện rộng. Chặn merge.
- **[High]** — Sai hành vi quan trọng hoặc regression trong tình huống có khả năng xảy ra. Chặn merge.
- **[Medium]** — Lỗi có tác động cụ thể trong phạm vi giới hạn.
- **[Low]** — Vấn đề nhỏ với tác động xác định được. Bỏ qua nhận xét thuần sở thích.

## Các bước

1. Xác định base, diff và hành vi cần giữ theo handoff.
2. Đọc diff cùng điểm vào, call site và test liên quan. Với review rộng, có thể gọi `explorer` để tìm call site và lần theo luồng dữ liệu. Lead tự tìm finding, gán ID và ghi điều kiện xảy ra, hành vi lỗi, tác động và bằng chứng.
3. Gọi `create_worker` một lần với `agent: "verifier"` để gửi toàn bộ finding Critical, High và Medium trong cùng batch. Nếu không có finding Medium trở lên, bỏ qua bước verify. Finding Low không cần đưa vào batch.
4. Nếu bất đồng với verdict, lead có thể tự kiểm tra thêm một lần. Nếu xác nhận lại finding, ghi bằng chứng và gắn nhãn **đã kiểm chứng**. Với các verdict còn lại, loại `refuted` khỏi báo cáo chính, chỉ ghi số lượng và lý do ngắn ở mục Kiểm chứng. Giữ `uncertain` với nhãn **chưa kiểm chứng** và `confirmed` với nhãn **đã kiểm chứng**. Giới hạn một vòng gọi `verifier` cho mỗi lần review.
5. Sắp xếp finding theo severity. Nêu hành vi quan trọng chưa kiểm chứng nếu điều đó ảnh hưởng đến kết luận.

## Kết luận và bàn giao

Trả kết quả cho Main. Kết luận **Yêu cầu sửa** khi có finding Critical hoặc High với verdict `confirmed` hoặc do lead tự xác nhận bằng bằng chứng. Nếu thiếu bằng chứng về hành vi quan trọng và chưa đủ căn cứ yêu cầu sửa, kết luận **Chưa đủ bằng chứng**. Trong các trường hợp còn lại, ghi **Không có vấn đề chặn merge trong phạm vi đã review**.

### Kết luận

Ghi kết luận đã chọn và lý do ngắn gọn.

### Kết quả

Với mỗi finding, ghi ID, **[Severity]**, nhãn verify, vị trí `tệp:dòng`, điều kiện xảy ra, tác động và hướng sửa nếu đã rõ.

### Kiểm chứng

Ghi lệnh hoặc phương pháp đã dùng, kết quả quan sát, số finding `refuted` đã loại cùng lý do ngắn và giới hạn của phần review.
