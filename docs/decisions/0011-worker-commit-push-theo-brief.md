# 0011. Worker được commit trong owned scope; push và PR chỉ khi Main cấp

**Status:** Accepted

## Context

Writer cần commit để reviewer có SHA, nhưng đẩy mã ra ngoài là hành động khó hoàn tác.

## Decision

Worker được commit trong owned scope: stage đúng path (không `git add -A`), kiểm return code trước khi lấy SHA, không amend SHA đã bàn giao. Push và mở PR từ xa chỉ khi brief của Main cấp rõ.

## Consequences

Main kiểm candidate (`git cat-file -e`, `git show --stat`) và chỉ giao một writer mỗi checkout. Chi tiết: `writer-rules.md`.

## Nguồn

Quyết định gốc: plans/261204-0759-distill-skills-to-workflows/plan.md:30 (D4) (kế hoạch tạm, không còn trong git). Mã hiện tại: `.utracode/agents/implementer/references/writer-rules.md`, `shared/profiles.ts`.
