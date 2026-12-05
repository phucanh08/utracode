// Sinh từ .utracode/commands bằng npm run sync:agents.

export const bundledCommands: readonly {
  name: string;
  description: string;
  argumentHint: string;
  argumentDefault?: string;
  title?: string;
  template: string;
}[] = [
  {
    "name": "docs-init",
    "description": "Tạo docs cho repo (AGENTS.md + docs/ + docs/decisions) bằng workflow update-documentation",
    "argumentHint": "[ghi chú]",
    "argumentDefault": "không nêu; mặc định toàn bộ repo.",
    "title": "Docs init",
    "template": "Người dùng vừa gõ lệnh /docs-init. Hãy tạo hoặc cập nhật tài liệu của repo hiện tại, mode `init`.\n\n- Giao một Worker chạy workflow `utracode:update-documentation` (dùng bản repo `.utracode/workflows/update-documentation.md` nếu có) với mode `init`. Điều phối theo quy trình sẵn có: brief, review, báo cáo.\n- Phạm vi/ghi chú từ người dùng (nguyên văn): $ARGUMENTS\n- Theo quy ước docs sẵn có của repo; chưa có thì dựng AGENTS.md + docs/ + docs/decisions. Không ghi đè CLAUDE.md đã có.\n- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.\n- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng."
  },
  {
    "name": "docs-migrate",
    "description": "Chuyển docs của repo cũ sang bộ khung AGENTS.md + docs/ + docs/decisions bằng workflow update-documentation",
    "argumentHint": "[phạm vi hoặc ghi chú]",
    "argumentDefault": "không nêu; mặc định toàn bộ docs hiện có của repo.",
    "title": "Docs migrate",
    "template": "Người dùng vừa gõ lệnh /docs-migrate. Hãy chuyển tài liệu của repo hiện tại sang bộ khung chuẩn, mode `migrate`.\n\n- Giao một Worker chạy workflow `utracode:update-documentation` (dùng bản repo `.utracode/workflows/update-documentation.md` nếu có) với mode `migrate`. Điều phối theo quy trình sẵn có: brief, review, báo cáo.\n- Phạm vi/ghi chú từ người dùng (nguyên văn): $ARGUMENTS\n- Đích: AGENTS.md + CLAUDE.md (`@AGENTS.md`) + docs/ + docs/decisions. Lập bảng ánh xạ tệp/mục cũ → đích mới; quyết định còn hiệu lực chuyển thành ADR.\n- Trước khi xoá hoặc gộp bất kỳ tệp cũ nào, dừng ở `[CẦN QUYẾT ĐỊNH]` kèm bảng ánh xạ; chỉ xoá sau khi người dùng duyệt. CLAUDE.md đã có nội dung thì giữ nguyên, chỉ thêm dòng `@AGENTS.md`; README.md giữ phần giới thiệu, cài đặt.\n- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.\n- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng."
  },
  {
    "name": "docs-update",
    "description": "Cập nhật docs khớp với thay đổi gần đây bằng workflow update-documentation",
    "argumentHint": "[phạm vi hoặc ghi chú]",
    "argumentDefault": "không nêu; mặc định khớp docs với các thay đổi gần đây so với nhánh đích (base của nhánh hiện tại).",
    "title": "Docs update",
    "template": "Người dùng vừa gõ lệnh /docs-update. Hãy tạo hoặc cập nhật tài liệu của repo hiện tại, mode `update`.\n\n- Giao một Worker chạy workflow `utracode:update-documentation` (dùng bản repo `.utracode/workflows/update-documentation.md` nếu có) với mode `update`. Điều phối theo quy trình sẵn có: brief, review, báo cáo.\n- Phạm vi/ghi chú từ người dùng (nguyên văn): $ARGUMENTS\n- Theo quy ước docs sẵn có của repo; chưa có thì dựng AGENTS.md + docs/ + docs/decisions. Không ghi đè CLAUDE.md đã có.\n- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.\n- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng."
  }
];
