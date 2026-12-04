# 0018. `allowSubWorkers: false` do harness chặn thật

**Status:** Accepted

## Context

Lời dặn trong prompt không ngăn được Worker tạo Worker con.

## Decision

`create_worker` nhận `allowSubWorkers` (mặc định `true`). Khi `false`, harness không cấp công cụ `create_worker` cho Worker con và mọi con cháu (metadata `utracode.noSubWorkers`), và `execute` từ chối nếu vẫn bị gọi. Tầng tối đa vẫn là 3.

## Consequences

Worker không có công cụ `create_worker` chỉ nhận câu "không tạo agent con". Nguồn ngoài 3 plan: PR #3.

## Nguồn

Quyết định gốc: CHANGELOG.md (PR #3, mục Changed); không có trong 3 plan (kế hoạch tạm, không còn trong git). Mã hiện tại: `index.server.ts:454,528,546`.
