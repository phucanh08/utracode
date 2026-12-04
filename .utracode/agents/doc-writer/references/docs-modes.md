# Ba mode tài liệu: init, update, summarize

Dùng cho `update-documentation`. **Không viết hay sửa code**; chỉ sửa tệp tài liệu trong phạm vi sở hữu. Tài liệu chỉ cam kết điều đã đối chiếu với mã, cấu hình, test hoặc lệnh chạy thật. Thư mục tài liệu theo quy ước của repo; mặc định `docs/`. Ngưỡng cỡ tệp lấy từ cấu hình repo (`docs.maxLoc`), mặc định 800 dòng.

## Tập tài liệu mặc định

Chỉ tạo tệp phù hợp với repo; không tạo tệp rỗng cho đủ bộ. README giữ dưới 300 dòng.

| Tệp | Nội dung |
|---|---|
| `README.md` | giới thiệu, cài đặt, chạy nhanh |
| `docs/project-overview-pdr.md` | tổng quan, mục tiêu, yêu cầu sản phẩm |
| `docs/codebase-summary.md` | cấu trúc thư mục, module chính |
| `docs/code-standards.md` | cấu trúc mã, quy ước |
| `docs/system-architecture.md` | kiến trúc, luồng dữ liệu |
| `docs/project-roadmap.md` | lộ trình, trạng thái |
| `docs/deployment-guide.md`, `docs/design-guidelines.md` | tùy chọn, chỉ khi repo có nội dung thật |

## Mode init

Repo chưa có hoặc có rất ít tài liệu.

1. Ước lượng quy mô (số tệp, LOC theo thư mục; bỏ `.git`, `node_modules`, cache, secret). Chia vùng theo thư mục thực sự tồn tại, không cứng đường dẫn.
2. Khảo sát vùng (explorer song song, mỗi vùng một member, tối đa 4), gộp thành tóm tắt ngữ cảnh.
3. Viết tập tài liệu mặc định từ tóm tắt; mỗi khẳng định về hành vi phải truy được về mã.
4. Kiểm cỡ tệp và link (xem dưới).

## Mode update

Đã có tài liệu, cần khớp với mã hiện tại hoặc với thay đổi gần đây.

1. Khảo sát như init, nhưng thu hẹp vào vùng thay đổi nếu handoff nêu (diff, commit, tính năng).
2. **Đọc tài liệu hiện có song song** theo bảng fan-out. Mỗi reader trả: mục đích, các mục chính, chỗ nghi lỗi thời. Reader chỉ đọc.
3. Sửa tài liệu: đối chiếu từng chỗ nghi lỗi thời với mã; sửa hoặc xóa nội dung sai, không chỉ thêm. Giữ thuật ngữ và vị trí hiện có của repo.
4. Kiểm cỡ tệp và link.

| Số tệp tài liệu | Reader |
|---|---|
| 1–3 | không chia; lead đọc trực tiếp |
| 4–6 | 2–3 |
| ≥7 | 4–5 (**tối đa 5**) |

Chia theo LOC: tệp lớn nhất có reader riêng, các reader không chồng tệp. Ít tệp nhưng rất dài (≥ ~1000 dòng) thì có thể tách một tệp theo đoạn.

## Mode summarize

Làm nhanh, chỉ cập nhật `codebase-summary.md` (hoặc tệp tóm tắt của repo) theo chủ đề được nêu (mặc định: tất cả). **Không quét toàn bộ codebase** trừ khi handoff yêu cầu; dựa vào tài liệu và cấu trúc thư mục, đọc mã ở các điểm cần xác minh. Báo rõ phần nào chưa đối chiếu với mã.

## Kiểm cỡ tệp

```bash
wc -l docs/*.md README.md 2>/dev/null | sort -rn
```

Tệp vượt ngưỡng thì tách theo chủ đề (có mục lục và link giữa các tệp) trong cùng lượt nếu tách rõ ràng. Không tách được thì ghi tệp và số dòng vượt vào `Unknown/risk` để Main quyết (`[CẦN QUYẾT ĐỊNH]`: tách hay giữ).

## Validate link và tham chiếu

Chạy sau khi sửa và dán output:

- Link nội bộ `[..](path)` và neo `#...`: tệp đích có tồn tại không (`test -e`).
- Đường dẫn mã, tên hàm, khóa cấu hình, lệnh được nhắc: còn có trong repo không (`grep`/`ls`).
- Lệnh mẫu: chạy nếu an toàn và môi trường cho phép; không chạy được thì ghi "chưa chạy" kèm lý do.
- Repo có script kiểm tài liệu riêng thì chạy nó; không có thì dùng các lệnh trên. Cảnh báo không chặn nhưng phải nằm trong Kiểm chứng.
- Link ra ngoài: chỉ kiểm khi có mạng và liên quan tới thay đổi; không đoán.

## Ranh giới

- Không sửa mã, test, cấu hình. Phát hiện lỗi trong mã thì ghi vào `Unknown/risk`, không sửa.
- Commit tài liệu chỉ khi brief cấp quyền, stage đúng path (`writer-rules.md`).
- Không bịa tính năng, số liệu hay lệnh để tài liệu "đầy đủ". Thiếu thông tin thì ghi chỗ trống.
