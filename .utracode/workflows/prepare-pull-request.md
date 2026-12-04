---
description: "Chuẩn bị tiêu đề, thân PR (Summary, Evidence, Merge Danger) và bằng chứng kiểm chứng cho pull request."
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

Mẫu thân PR và cách chọn hình: `read_agent_reference` với `agent: pr-writer`, `path: pr-template.md`.

## Các bước

1. Xác định nhánh đích `<base>` và nhánh nguồn `<head>`. `git fetch origin`, rồi lấy diff **từ remote**: `git diff origin/<base>...origin/<head>` và `git log origin/<base>..origin/<head>`. Không dùng diff cục bộ (`main...HEAD`, `--cached`, `status`) vì lẫn thay đổi chưa push. Nhánh chưa có trên remote hoặc diff rỗng thì báo, không tự push.
2. **Quét secret** trên diff đó (lệnh trong `pr-template.md`). Có khớp thật thì dừng, không đưa giá trị vào PR, báo Main.
3. Review diff. Khi cần review chuyên sâu, giao `code-reviewer` với phạm vi `origin/<base>...origin/<head>`, yêu cầu bằng chứng cho từng lỗi chặn merge. Giao lỗi chặn cho `bug-fixer`, hành vi thiếu test cho `test-writer`, rồi nhờ `code-reviewer` kiểm tra lại. Các bản sửa phải commit; chỉ push khi brief của Main cấp rõ.
4. Soạn tiêu đề (conventional commit, <72 ký tự) và thân PR theo mẫu repo nếu có, không thì theo `pr-template.md`:
   - **Summary**: một hình nhỏ nhất làm rõ thay đổi (pseudocode, call tree, diff sketch hoặc mermaid), không viết lại diff bằng lời.
   - **Evidence**: trước/sau bằng output hoặc test thật; không có thì ghi lý do.
   - **Merge Danger**: cửa một hay hai chiều, blast radius, cấu hình/migration/bước triển khai nếu có.
5. **Ghi trạng thái push**: đã push tới `origin/<head>` hay chưa. Chỉ tạo hoặc cập nhật PR trên dịch vụ từ xa khi brief cho phép rõ; mặc định chỉ trả bản nháp.

## Kết luận và bàn giao

### Kết luận

Nêu trạng thái: bản nháp, hoặc PR đã tạo/cập nhật.

### Kết quả

Tiêu đề, thân PR, nhánh đích, trạng thái push, liên kết PR nếu có.

### Kiểm chứng

Phạm vi diff đã đối chiếu (`origin/<base>...origin/<head>`, SHA đầu cuối), kết quả quét secret và review, phần còn thiếu.
