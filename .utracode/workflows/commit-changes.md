---
description: "Gom thay đổi trong phạm vi sở hữu thành các commit theo ý định, quét secret, trả candidate base..head."
agent: implementer
---

# Commit thay đổi

Quy tắc commit gate (kiểm unmerged/staged, chỉ stage đúng path, kiểm return code, không amend SHA đã bàn giao, hook) nằm ở `writer-rules.md` mục 1 (`read_agent_reference`, `agent: implementer`); không lặp lại ở đây. Workflow này chỉ đóng gói việc đã làm, không sửa code cho commit dễ hơn.

## Các bước

1. **Kiểm cổng** theo `writer-rules.md` mục 1. Có path staged hoặc thay đổi ngoài owned scope thì `BLOCKED` kèm `git status --porcelain`; không `stash`, `reset`, `clean`, `checkout --` hộ. Working tree trong scope đã sạch thì báo "không cần commit mới", không tạo commit rỗng.
2. Ghi `base=$(git rev-parse HEAD)` (hoặc base của handoff; phải là tổ tiên của HEAD). Đọc diff đủ để hiểu ý định: staged, unstaged, untracked, xoá, đổi tên.
3. **Quét secret** trên đúng phần sắp stage, trước commit đầu:
   ```bash
   git diff -- <path> | grep -nE "(AKIA[0-9A-Z]{16}|api[_-]?key|token|password|secret|credential|private[_-]?key|-----BEGIN|(mongodb|postgres|mysql|redis)://)"
   git status --porcelain -- <path> | grep -E "\.(env|pem|key|p12)$|credentials\.json|secrets\.json"
   ```
   Có khớp thật (không phải tên biến) thì `BLOCKED`, không đưa giá trị vào commit hay báo cáo.
4. **Chia nhóm theo ý định**, không theo loại tệp: nền tảng/config trước phần phụ thuộc; mã nguồn và test chứng minh cùng hành vi đi chung; docs tách khi tự có nghĩa; tệp generated chỉ khi là deliverable. Một nhóm không kéo path ngoài scope. Không gộp cả cây thành một `chore`.
5. **Quality gate một lần** trước commit đầu bằng lệnh fast/unit trong brief hoặc `CLAUDE.md`. Không có lệnh hoặc không chạy được thì ghi `skipped` kèm lý do. Không chạy lane độc quyền (port, DB, full suite) nếu brief chưa cấp.
6. **Commit từng nhóm**: `git add <path>...` → `git commit -m "type(scope): chủ đề" -m "vì sao nhóm này đi cùng"` → kiểm `rc` → `git show --stat HEAD` chỉ chứa path hợp lệ. Lặp cho nhóm tiếp.
7. **Chốt candidate**: `git merge-base --is-ancestor "$base" HEAD`, `git log --oneline "$base"..HEAD`, `git diff --stat "$base" HEAD`.
8. **Push chỉ khi brief của Main cấp rõ.** Remote không phải quyền push. Không có quyền thì ghi "chưa push — chưa có quyền". Không force push.

## Kết luận và bàn giao

### Kết luận

Outcome: `complete` | `blocked` kèm lý do.

### Kết quả

```text
Candidate  <head sha> (base <base sha>, nhánh <tên>)
Commits    <sha> type(scope): chủ đề (mỗi commit một dòng)
Scope      <path đã đổi>
Push       chưa push — chưa có quyền | đã push tới <remote>/<nhánh>
Ngoài scope <path chưa commit và vì sao, hoặc không có>
```

### Kiểm chứng

Lệnh quét secret và quality gate kèm output thật (hoặc `skipped` + lý do); output `git show --stat` và `merge-base --is-ancestor`. Người chấm dùng `git diff base head`, không dùng danh sách message. Thêm Unknown/risk và Ownership theo handoff 6 ô.
