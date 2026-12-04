# 0018. `allowSubWorkers: false` do harness chặn thật

**Status:** Accepted

## Context

Lời dặn trong prompt không ngăn được Worker tạo Worker con.

## Decision

`create_worker` nhận `allowSubWorkers` (mặc định `true`). Khi `false`, harness chặn thật việc tạo Worker con ở mọi con cháu, không chỉ dặn trong prompt. Cơ chế: [architecture.md](../architecture.md#tạo-worker). Tầng tối đa vẫn là 3.

## Consequences

Worker không có công cụ `create_worker` chỉ nhận câu "không tạo agent con". Nguồn ngoài 3 plan: PR #3.

## Nguồn

Quyết định gốc: CHANGELOG.md (PR #3, mục Changed); không có trong 3 plan. Mã hiện tại: `index.server.ts:454,528,546`.
