# UtraCode

UtraCode điều phối nhiều agent theo vai trò cho Paseo. Plugin không cài profile agent lên host: agent do plugin định nghĩa được `create_worker` dùng trực tiếp.

- **Worker** là mẫu vai trò dùng khi tạo agent động qua `create_worker`. Worker tầng 1 và 2 có thể dùng `create_worker` để tạo Worker con trong cùng workspace. Worker tầng 3 trực tiếp xử lý phần việc. Số tầng lưu trong metadata của Worker và được kiểm tra khi dùng `create_worker`; agent Paseo thông thường không có metadata tầng. Hướng dẫn ủy quyền (và bảng chọn model) chỉ do hook mở phiên thêm vào prompt đúng một lần, theo tầng thật; system prompt của Worker và `worker/AGENT.md` không lặp lại, và Worker không có công cụ `create_worker` (tầng 3, hoặc `allowSubWorkers: false`) chỉ nhận câu "không tạo agent con".
- **WorkFlow Maker** ưu tiên thư mục workflow theo quy ước của kho mã, mặc định `.utracode/workflows/`. Khi repo chưa có workflow phù hợp, agent đọc bộ workflow đi kèm plugin và workflow tuỳ chỉnh trên host qua `read_workflow` và trả tham chiếu cho Main. Main dùng `create_workflow_maker` để khởi chạy agent này.

Quy trình: với mỗi task, Main gọi `create_workflow_maker` để tìm hoặc tạo workflow phù hợp. Workflow khai báo agent `lead` và `team` (roster member); lead nhận roster trong handoff và gọi member khi cần theo mô hình Main → lead → member → trợ lý của member. Main hoặc lead dùng `create_worker` để dựng Worker từ định nghĩa agent (repo, rồi bản tuỳ chỉnh trên host, rồi bản đi kèm). Agent tạo qua `create_worker` bắt đầu ở tầng 1. Plugin không gắn gì vào profile của host; phiên bản cũ từng cài profile, và tab **Agents** hiện nút **Gỡ profile UtraCode cũ khỏi host** khi còn phát hiện chúng.

Plugin yêu cầu Paseo 0.18.2 trở lên và hỗ trợ điều phối với Codex hoặc Claude.

## Workflow và agent đi kèm

### Workflow hướng dẫn (`.utracode/workflows/<id>.md`)

Frontmatter: `description`, `agent` (lead), `team` (tuỳ chọn). Main hoặc Worker đọc qua `read_workflow`; `create_worker` với `workflow` gắn workflow vào Worker.

| Workflow | Lead | Việc |
|---|---|---|
| `clarify-task` | `planner` (khai báo) | **Main tự chạy**, hỏi người dùng trực tiếp: Task Contract 6 ô, mỗi vòng ≤5 câu kèm đáp án đề xuất, chưa đủ ô thì không giao writer. `mainInstructions` có một dòng trỏ tới nó |
| `brainstorm` | `planner` | Phần hỏi mở đầu do Main làm (như `clarify-task`); Worker scout code và docs, đưa 2–3 phương án có trade-off, tranh luận rồi chốt (`[CẦN QUYẾT ĐỊNH]` khi người dùng chưa chọn). **Cấm triển khai**; kết thúc bằng một báo cáo và hỏi có chuyển sang `plan-changes` không |
| `research` | `explorer` | Chỉ nguồn gốc (docs chính thức, source, spec), tối đa khoảng 5 lượt tìm, trích nguồn từng ý. `explorer` không có Write/Edit nên lead trả nội dung báo cáo, `doc-writer` ghi vào `plans/reports/` của repo đích khi brief yêu cầu lưu (lead gọi như member, hoặc Main giao sau) |
| `explore-codebase` | `explorer` | Ước lượng quy mô, chia vùng thư mục không chồng nhau cho tối đa 4 `explorer` song song, ba mức sâu Quick/Standard/Deep; trinh sát chống làm lại (local → upstream → docs đúng version); trả brief 6 ô gắn nhãn evidence + *Relevant files* + *Unresolved questions* |
| `plan-changes` | `planner` (chỉ đọc) | Scope challenge (EXPANSION/HOLD/REDUCTION), chẻ lát dọc có blocking edge (refactor rộng: expand → migrate → contract), Now/Next/Later với writer lease (mỗi checkout một writer), `[CẦN QUYẾT ĐỊNH]` khi ≥3 item hoặc chạm boundary; đầu vào có thể là log CI |
| `implement-feature` | `implementer` | Gate plan và tiêu chí nghiệm thu trước khi code, vòng test → debug, review tối đa 3 vòng, sync-back |
| `write-tests` | `test-writer` | Kịch bản biên 12 chiều, chốt seam, làm lát dọc |
| `refactor-code` | `refactorer` | Refactor giữ hành vi |
| `code-review` | `code-reviewer` | Review theo hai trục tách riêng (Spec: MISSING/EXTRA/WRONG kèm dòng spec; Chất lượng: chuẩn repo trước, smell baseline Fowler sau) cộng adversarial có scope gate, rồi một batch finding từ Medium trở lên sang `verifier` khác provider |
| `commit-changes` | `implementer` | Gom commit theo ý định trong owned scope, quét secret (nội dung đã stage và dải commit), kiểm return code, trả candidate `base..head`; chỉ push khi brief cấp |
| `prepare-pull-request` | `pr-writer` | Diff `origin/base...origin/head`, quét secret, thân PR gồm Summary/Evidence/Merge Danger và trạng thái push |
| `ship-pr` | `implementer` | Preflight → merge target → test (đỏ thì dừng) → `review-verify` (mỗi finding Critical/High: sửa / bỏ qua / báo nhầm) → commit → push (khi Main cấp) → PR |
| `update-documentation` | `doc-writer` | Ba mode init/update/summarize, đọc song song tối đa 5 reader theo số tệp hoặc LOC, kiểm cỡ tệp và link; không viết code |
| `retro` | `doc-writer` | Mode sprint (metric git: commit, LOC, hotspot, churn; không bịa số, thiếu thì `N/A`) và mode session (đề xuất cải thiện môi trường của agent, xếp theo mức nghiêm trọng) |

Workflow có `team`: `implement-feature` (4), `prepare-pull-request`, `ship-pr` (3 mỗi cái), `code-review`, `brainstorm` (2 mỗi cái), `explore-codebase`, `research`, `update-documentation` (1 mỗi cái). `teamInstructions` ghi tối đa ba vòng review → sửa.

### Workflow script (`.utracode/workflows/<id>.workflow.js`)

Chạy bằng `run_workflow` trong sandbox; chi tiết ở **Workflow script**.

| Script | Việc |
|---|---|
| `review-verify` | Review theo commit, ba trục, verifier khác provider |
| `fix-bug` | Chẩn đoán có kỷ luật rồi sửa (thay cho `fix-bug.md` cũ) |
| `security-audit` | STRIDE, OWASP, dependency, secret; chỉ đọc |
| `predict-change` | Năm persona dự báo tác động của một đề xuất |
| `plan-redteam` | 2–4 reviewer phản biện một plan |
| `implement-verify` | Vòng implement → test → review tối đa 3 vòng |
| `optimize-metric` | Vòng tối ưu một metric đo được (ghi vào repo) |

### Agent

12 thư mục trong `.utracode/agents/`: `bug-fixer`, `code-reviewer`, `doc-writer`, `explorer`, `implementer`, `planner`, `pr-writer`, `refactorer`, `test-writer`, `verifier`, `workflow-maker` và `worker` (mẫu cho Worker động, không có mặc định). `explorer` và `planner` bị cấm Write/Edit; `verifier` và `code-reviewer` chỉ có Read, Grep, Glob, Bash. Agent chỉ đọc không có Candidate trong handoff.

## Quy ước chung

- **Brief giao Worker**: Objective · Premise (ràng buộc có nguồn tách khỏi lựa chọn đang dùng) · Owned scope · Excluded · Authority · Concurrency (`read-only`/`exclusive-writer`, mỗi checkout một writer) · Verification · Handoff contract. Mẫu ở `workflow-maker/references/workflow-template.md`; `mainInstructions` nhắc các trường này.
- **Handoff 6 ô**: Outcome · Candidate · Scope · Verification · Unknown/risk · Ownership. Worker chỉ đọc bỏ Candidate. Với workflow `.md`, ba mục Kết luận / Kết quả / Kiểm chứng chính là handoff.
- **Quyền commit và push**: Worker (writer) được commit trong owned scope, chỉ stage đúng path (không `git add -A`), kiểm return code trước khi lấy SHA, không amend SHA đã bàn giao. **Push và mở PR từ xa chỉ khi brief của Main cấp rõ**; `mainInstructions` yêu cầu Main kiểm candidate (`git cat-file -e`, `git show --stat`) và chỉ giao một writer mỗi checkout. Chi tiết (commit gate, proof L1–L3, oracle độc lập) ở `implementer/references/writer-rules.md`.
- **Bằng chứng**: bug fix và feature có contract cần RED → GREEN (L2); auth, tiền, state machine, security cần thêm MUTATE → RED → RESTORE → GREEN (L3). Expected lấy từ spec/contract/bug report, không lấy từ output hiện tại; cấm nới assertion, xoá/skip test, update snapshot mù. Không tự nghiệm thu.
- **Nhãn evidence** (`explorer`): Local / Upstream / Docs (kèm version) / Inference; Unknown là kết quả hợp lệ.

### Cần quyết định của người dùng

- Câu hỏi cần trước khi làm do **Main tự hỏi** (`clarify-task`, phần mở đầu của `brainstorm`).
- Worker cần quyết định giữa chừng kết thúc lượt bằng khối `[CẦN QUYẾT ĐỊNH]` đứng đầu dòng (câu hỏi và các lựa chọn). Hướng dẫn nằm sau đoạn bàn giao, không đổi `workerHandoff` để hook nhận diện profile cũ. Tin báo hoàn thành của Worker được làm nổi bật; Main hỏi người dùng rồi chuyển câu trả lời bằng `send_agent_prompt`.
- Script bắt buộc người dùng quyết định thì `return { status: "needs_decision", questions: [...] }` và kết thúc, không chặn chờ. Tin `[UtraCode]` ghi rõ "CẦN QUYẾT ĐỊNH". Main hỏi người dùng rồi chạy lại `run_workflow` với cùng `name`/`scriptPath`, `resumeFromRunId`, args gốc (run không lưu args) và thêm `args.decisions`; các bước đã xong dùng cache (xem **Resume**).

## Tuỳ chỉnh workflow và agent

Màn **Settings → Plugins → UtraCode** có hai tab: **Workflows** và **Agents**. Hai tab liệt kê, xem, tạo, sửa và xoá workflow và agent chuyên trách của plugin. Trên màn rộng, danh sách nằm cạnh form chi tiết; trên điện thoại hoặc cửa sổ hẹp, bấm một mục để mở form và dùng nút quay lại để về danh sách.

- **Workflows** quản lý workflow hướng dẫn (mô tả, agent lead, team, nội dung Markdown) và workflow script. Script được kiểm tra bằng cùng bộ kiểm tra `meta` mà `run_workflow` dùng trước khi lưu. Agent lead và member phải là agent có trên host.
- **Agents** quản lý ID, tên hiển thị, ghi chú, mode (`default`, `auto`, `bypass`), provider/model/effort mặc định, `tools`, danh sách công cụ bị cấm và system prompt (mỗi công cụ một dòng), cùng khối **Provider tạm tắt**. ID `worker` dùng riêng cho Worker động. Khi host còn profile do plugin cài trước đây, tab hiện nút **Gỡ profile UtraCode cũ khỏi host**. Một profile chỉ bị gỡ khi ID thuộc tập agent của plugin (bản đi kèm, bản tuỳ chỉnh, `workflow-maker`, cùng `worker`, `utracode-worker`, `utracode-lead`) và system prompt mang dấu hiệu do plugin sinh ra (bắt đầu bằng tiêu đề cùng đoạn mở đầu của prompt định nghĩa, hoặc chứa đoạn handoff của plugin). Profile trùng ID nhưng prompt khác được giữ nguyên và tab ghi rõ lý do.

Nhãn nguồn của mỗi mục:

- **Mặc định**: bản đi kèm plugin, chỉ đọc. **Nhân bản** để tạo bản tuỳ chỉnh (giữ ID để ghi đè, đổi ID để tạo mục mới).
- **Tuỳ chỉnh**: bản lưu trên host. Bản trùng ID với bản mặc định có nút **Khôi phục mặc định**, các bản khác có nút **Xoá**; cả hai hỏi xác nhận.
- **Repo**: tệp trong `.utracode/` của một workspace, chỉ đọc trong Settings. Chọn workspace ở mục **Lớp repo**.

Bản tuỳ chỉnh lưu trên máy chạy daemon, trong `plugin-data/utracode/` dưới daemon home (`$PASEO_HOME`, mặc định `~/.paseo`), dùng chung cho mọi client kết nối tới host. Cấu trúc giống `.utracode/`: `workflows/<id>.md`, `workflows/<id>.workflow.js`, `agents/<id>/AGENT.md`. Mỗi tệp tối đa 128 KiB; ID là slug viết thường tối đa 64 ký tự; plugin không đọc hoặc ghi qua liên kết tượng trưng. Dữ liệu không bị xoá khi gỡ plugin và không gửi ra ngoài host.

Thứ tự ưu tiên khi nạp: repo, bản tuỳ chỉnh trên host, bản đi kèm.

- `create_worker` với `agent` tìm `.utracode/agents/<id>/AGENT.md` trong thư mục làm việc của agent gọi, rồi host, rồi bản đi kèm. Agent trong repo không được dùng mode `bypass`.
- `create_worker` với `workflow` dạng `utracode:<id>` dùng bản tuỳ chỉnh trên host rồi bản đi kèm; ID không tiền tố tìm `.utracode/workflows/<id>.md` trong repo trước. Đường dẫn tệp vẫn được đọc từ repo.
- `run_workflow` với `name` tìm script trong repo, rồi host, rồi bản đi kèm; `utracode:<name>` bỏ qua repo, dùng bản tuỳ chỉnh trên host rồi bản đi kèm của plugin **đang cài** (có thể cũ hơn repo). `agentType` trong script theo cùng thứ tự với `agent`.
- `read_workflow` và danh mục gửi cho WorkFlow Maker gồm cả workflow tuỳ chỉnh trên host; nếu `workflow-maker` có bản tuỳ chỉnh, `create_workflow_maker` dùng bản đó.

Bản tuỳ chỉnh hoặc bản trong repo bị lỗi định dạng được đánh dấu **Lỗi**; công cụ dùng tới mục đó trả lỗi thay vì quay về bản mặc định. Bản lỗi ở lớp bị che khuất không ảnh hưởng lớp đang có hiệu lực. Workflow trên host có agent lead đã bị xoá cũng trả lỗi với `create_worker`, trừ khi truyền `agent`. Tệp Markdown không có YAML metadata trong `.utracode/workflows/` của repo bị bỏ qua.

### References của agent

Agent có thể kèm thư mục `references/` (thư mục con tới 3 cấp, tối đa 100 tệp, mỗi tệp tối đa 128 KiB; từ chối liên kết tượng trưng và đường dẫn thoát khỏi `references/`). Nội dung **không** được nhúng vào system prompt: `create_worker` chỉ chèn danh sách tên tệp kèm hướng dẫn gọi tool `read_agent_reference` (`agent`, `path`; bỏ `path` để liệt kê); các bước `agent()` của workflow script cũng nhận danh sách này. Thứ tự tra cứu như `AGENT.md`: repo, host (`plugin-data/utracode/agents/<id>/references/`), bản đi kèm; lớp đầu tiên có tệp thắng trọn gói. Bản đi kèm do `scripts/sync-agents.mjs` đóng gói vào `server/agent-references.generated.ts`. Settings chưa có UI cho references.

| Agent | References |
|---|---|
| `implementer` | `writer-rules.md`, `optimize-loop.md` (các writer khác — `bug-fixer`, `refactorer`, `test-writer`, `doc-writer` — đọc `writer-rules.md` qua `agent: implementer`) |
| `explorer` | `recon-protocol.md`, `research-brief-template.md` |
| `doc-writer` | `docs-modes.md` |
| `planner` | `scope-challenge.md`, `plan-template.md`, `replan-triggers.md`, `predict-personas.md`, `redteam-personas.md` |
| `code-reviewer` | `smell-baseline.md`, `spec-compliance.md`, `adversarial-scope-gate.md`, `drift-checklist.md`, `security-checklist.md` |
| `bug-fixer` | `diagnosis-loop.md`, `hypotheses-instrument.md`, `hitl-loop.template.sh` (mẫu, không phải workflow script) |
| `test-writer` | `scenario-dimensions.md`, `test-anti-patterns.md` |
| `pr-writer` | `pr-template.md` |
| `workflow-maker` | `workflow-template.md` |

## Tạo Worker

Gọi `create_worker` với `title` và `task`; có thể thêm `workflow`, `agent`, `fork`, `allowSubWorkers` và `provider`, `model`, `effort`. `allowSubWorkers: false` (mặc định `true`, giữ hành vi cũ) làm harness không cấp công cụ `create_worker` cho Worker con và mọi con cháu (metadata `utracode.noSubWorkers`), và `execute` từ chối nếu vẫn bị gọi; đây là cơ chế chặn thật, không chỉ lời dặn trong brief. Vai trò chọn theo `agent`, rồi trường `agent` của workflow, và cung cấp hướng dẫn, mode, giới hạn công cụ và model mặc định. Mode `auto` ứng với `auto-review` trên Codex và `auto` trên Claude. Tiêu đề Worker động hiển thị model đã chọn.

### Provider, model và effort

Agent có thể đặt `provider`, `model` và `effort` mặc định trong `AGENT.md`; cả 11 agent đi kèm (trừ `worker`) đều có, ví dụ `explorer` dùng `claude/claude-haiku-5-5` (low), `verifier` dùng `codex/gpt-6.2-sol` (medium), `code-reviewer` và `planner` dùng `claude/claude-opus-5-5` (high).

- Tham số của `create_worker` hoặc `agent()` thắng mặc định. Mặc định chỉ áp khi cùng provider với lựa chọn; ghi đè sang provider khác phải truyền cả `model` và `effort`.
- Worker động và agent không có mặc định cần `provider` và `model`; Worker động có thể bỏ `effort` nếu model hỗ trợ `medium`.
- Plugin tra danh sách model và effort trên host (cache 5 phút) và trả các lựa chọn hợp lệ khi thiếu hoặc sai.
- **Model mặc định không dùng được** (không tồn tại, provider không khả dụng, hết quota): plugin chọn model khác, ưu tiên cùng provider rồi provider còn lại, giữ effort nếu hợp lệ, và ghi thông báo vào kết quả. Model do bên gọi truyền rõ không bị thay: sai thì trả lỗi kèm lựa chọn hợp lệ. Trong `agent()` của script, bước bị rate limit/quota/quá tải chạy lại một lần với model dự phòng (tôn trọng giới hạn của run; bước verifier không chuyển sang provider của reviewer). Với Worker tạo qua `create_worker`, bị limit giữa chừng thì plugin chỉ báo Main kèm gợi ý model, không tự tạo lại.
- **Kiểm chứng chéo**: chọn provider khác bên tạo kết quả. Trong `review-verify`, reviewer mặc định chạy Claude và verifier mặc định chạy Codex. Nếu bên gọi không truyền rõ provider verifier mà provider mặc định hoặc dự phòng trùng provider reviewer thực tế, plugin chuyển verifier sang provider còn lại. Provider còn lại không khả dụng (vd. hết quota) thì verifier chạy cùng provider, ghi log và thêm trường `verification` ("Kiểm chứng cùng provider ...") thay vì báo lỗi. Bên gọi truyền rõ provider verifier trùng reviewer thì báo lỗi, trừ khi chỉ còn một provider bật.

### Provider tạm tắt

Tab **Agents** có khối **Provider tạm tắt** (mỗi provider một nút bật/tắt). `disabledProviders` (vd. `["codex"]`) lưu trong `settings.json` dưới `plugin-data/utracode/`, được đọc mỗi lần chọn model nên có hiệu lực ngay, không cần khởi động lại. Không tắt được mọi provider: danh sách tắt hết bị từ chối, và nếu tệp bị sửa tay thành tắt hết hoặc hỏng thì runtime coi như không tắt gì.

- Provider **mặc định** (từ `AGENT.md` hoặc mặc định của Worker/WorkFlow Maker/fork) bị tắt: chuyển sang provider còn lại bằng cơ chế model dự phòng và ghi "Đã dùng X thay cho Y vì provider Y đang tạm tắt". Áp dụng cho `create_worker`, `create_workflow_maker` và `agent()`; gợi ý model dự phòng khi bị rate limit cũng bỏ qua provider tắt.
- Provider hoặc model **truyền rõ** thuộc provider tắt: báo lỗi "Provider ... đang tạm tắt" kèm provider còn bật và hướng dẫn `list_models`.
- **Kiểm chứng cùng provider khác model**: `excludedProvider` (provider của bên tạo kết quả) vẫn áp dụng. Nếu provider khác duy nhất bị tắt, bước kiểm chứng chạy **cùng provider, khác model** (`excludedModel`; provider chỉ có một model thì dùng cùng model và ghi rõ). Kết quả `agent()` (với `includeProvider`) là `{ provider, model, value }`; có `sameProviderVerification: true`, log run có dòng `sameProviderVerification: ...`, và script ghi vào `unknownRisk`/`verification` như trường hợp provider khác hết quota. Chọn rõ provider verifier trùng bên tạo kết quả chỉ được phép khi chỉ còn một provider bật; model cũng không được trùng.
- Script có biến toàn cục `enabledProviders` (mảng đóng băng). `review-verify`, `fix-bug`, `security-audit`, `plan-redteam`, `implement-verify` chỉ báo lỗi "hai provider chọn rõ trùng nhau" khi `enabledProviders.length > 1`. `predict-change` không có ràng buộc này.
- `mainInstructions` và lời nhắc của Worker có thêm dòng "Provider đang tạm tắt: ... Chỉ dùng ..." khi có provider tắt.
- Giới hạn: `enabledProviders` chụp một lần khi run bắt đầu, còn resolver đọc lại cấu hình ở mỗi `agent()`; đổi cấu hình giữa run (hoặc resume sau khi đổi) có thể làm bước verifier báo trùng provider và coi như chưa kiểm chứng. Dòng nhắc trong system prompt chỉ tính lúc mở phiên nên có thể cũ. Khi nhiều bên tạo kết quả chạy trên model khác nhau, `excludedModel` chỉ lấy model của bên đầu tiên.

### Giới hạn công cụ (`tools`)

`tools` trong `AGENT.md` là allowlist công cụ built-in; bỏ trống nghĩa là dùng mọi công cụ. `disallowedTools` cấm thêm.

- **Claude**: plugin chặn bằng `disallowedTools` = built-in của Claude Code − `tools` − ToolSearch ∪ `disallowedTools`. Plugin KHÔNG gửi khoá `tools` vì Paseo 0.18.2 từ chối (`Unrecognized key: "tools"`). Công cụ MCP (`mcp__*`) không bị ảnh hưởng. Danh sách built-in là hằng cố định (`claudeBuiltInTools`, `shared/profiles.ts`): built-in mới của Claude Code cần bổ sung vào đó.
- **ToolSearch luôn được phép** (trừ khi `disallowedTools` ghi rõ): nó chỉ nạp schema công cụ MCP của Paseo như `create_worker`, `read_workflow`, `read_workflow_result`; quyền dùng thật vẫn theo từng công cụ. Built-in khác, như `Skill`, vẫn bị chặn nếu không có trong `tools`.
- **Codex** không có cơ chế chặn: plugin chỉ thêm lời nhắc vào system prompt, nên đây là hướng dẫn chứ không phải rào chắn. Agent có `tools`/`disallowedTools` chạy trên Codex vẫn có thể ghi tệp. Rà ngày 2026-12-04 (Paseo 0.18.2) trước khi giữ nguyên hành vi:
  - `inspect_provider codex` và `list_providers` chỉ liệt kê 3 mode: `auto` (workspace-write, hỏi duyệt), `auto-review` (cùng quyền workspace-write) và `full-access`. Không có mode read-only; `plan` chỉ có ở Claude và OpenCode.
  - `toolPolicy` của Paseo (`protocol/dist/agent-types.d.ts`) chỉ có `preapproved` (cho phép trước công cụ MCP), không có đường từ chối.
  - `providerOptions` được truyền tới provider nhưng không có khoá sandbox/approval nào được công bố cho Codex (Claude chỉ nhận `disallowedTools`).
  - Vì vậy không ánh xạ `tools`/`disallowedTools` sang mode Codex, và không thay bằng lời dặn mạnh hơn trong prompt. Cần chặn ghi thật thì chọn agent chạy Claude (hoặc OpenCode mode `plan`); đổi lại khi Paseo thêm mode/sandbox read-only cho Codex.

### Fork

`create_worker` với `fork: true` cho Worker con nhận phần hội thoại gần nhất của agent gọi (cũ → mới) làm tệp đính kèm, tối đa 100 KiB và mỗi mục tối đa 8 KiB, phần cũ hơn bị lược.

- Mặc định kế thừa provider, model và effort của agent gọi; chỉ sang provider khác khi truyền rõ `provider` (kèm `model`, `effort`). Không dùng kèm `agent` hoặc `workflow`.
- Rủi ro: hội thoại được gửi nguyên văn tới provider của Worker con, nên sang provider khác thì thông tin nhạy cảm đã xuất hiện cũng bị gửi sang. Plugin chưa lọc.

Mỗi tin `[UtraCode]` có `messageId` và được ghi vào metadata của agent nhận trước khi xếp hàng. Lead chỉ báo hoàn thành khi các member đã gửi kết quả, các run đã dừng và timeline xác nhận mọi tin đang chờ thuộc lượt đã kết thúc. Danh sách tin đang chờ được khôi phục sau khi reload plugin.

## Workflow script

Main và Worker tầng 1 dùng `run_workflow`. Truyền `name` (tìm `.utracode/workflows/<name>.workflow.js` trong thư mục làm việc, rồi host, rồi bản đi kèm) hoặc `scriptPath`, cùng `args` (JSON), `budget.maxTokens` và `resumeFromRunId`. Plugin trả `runId` ngay sau khi nạp script rồi gửi kết quả qua tin `[UtraCode]`.

Script bắt đầu bằng `export const meta = { name, description, phases: [{ title, detail }] }` (`detail` tuỳ chọn). Hỗ trợ `await` và `return` ở cấp cao nhất, cùng `agent(prompt, { provider, model, effort, label, phase, schema, agentType, timeoutMs })`, `parallel(thunks)`, `pipeline(items, ...stages)`, `phase(title)`, `log(msg)`, `budget.spent()`, `budget.remaining()`. `agent()` dùng mặc định của `agentType`; truyền `provider`/`model`/`effort` để ghi đè (hoặc `model` dạng `provider/model`). Agent không có mặc định mà thiếu hoặc sai cấu hình thì bước trả `null` và ghi hướng dẫn vào log. Stage của `pipeline` nhận `(prev, item, index)`. Lỗi của một item hay thunk cho kết quả `null`. Runner ghi lại mọi bước lỗi (`agent()` trả `null`, thunk của `parallel` hay stage của `pipeline` ném lỗi) và đưa vào kết quả run: nếu script trả object thì thêm `failedSteps: [{ step, reason }]` (không giới hạn số bản ghi; tin IPC chỉ mang tối đa 200 bản đầu kèm tổng số) và hạ `status` từ `done` hoặc không có status xuống `partial`; status khác (`failed`, `needs_decision`, `no_review`, kết quả riêng của script) giữ nguyên. Quyết định (S-SPEC-05, người dùng chọn giữ nguyên): kết quả không phải object (`null`, chuỗi, mảng) KHÔNG bị bọc và không có `status`; bước lỗi chỉ được báo qua dòng "CÓ BƯỚC LỖI" kèm tên bước trong tin hoàn thành, vì bọc sẽ đổi hợp đồng của script tự viết. Mỗi kết quả `null` hay ngoại lệ của một thunk/stage trong `parallel`/`pipeline` tự ghi đúng một bản `parallel[i]`/`pipeline[i]`, kể cả khi các nhóm chạy chồng hoặc lồng nhau: **có thể trùng** với bản của `agent()` lỗi bên trong thunk (hoặc của nhóm con), **không bao giờ mất**. `partial` nghĩa là "từng có bước lỗi", kể cả khi bước đó đã được script thử lại thành công; xem `failedSteps`. Các script đi kèm không còn `return null` khi mọi bước lỗi: `review-verify`, `plan-redteam`, `predict-change`, `security-audit` trả `{ status: "failed", reason }`. Sandbox không chạy shell: bước cần lệnh git/test dùng `agent()` rẻ (`explorer`) và trả output thô theo schema.

Giới hạn mỗi run: 4 agent đồng thời, 50 lượt khởi tạo agent, mặc định 2 triệu token (kiểm theo lượt đã kết thúc), tối đa 30 phút; mỗi agent mặc định tối đa 10 phút. Kết quả theo handoff 6 ô (`outcome`, `candidate`, `scope`, `verification`, `unknownRisk`, `ownership`) trừ khi ghi khác. Với các script có `args.<role>` (provider/model/effort cho từng bên), hai bên cùng provider thì script báo lỗi trước khi gọi agent (trừ khi chỉ còn một provider bật).

Giới hạn redact của fork (`server/redact.ts`): nháy đơn theo quy tắc shell (không có escape), nên giá trị kiểu Python `'q\'tail-secret'` chỉ được che đến nháy đơn kế tiếp và phần đuôi `tail-secret` có thể lộ; nháy kép theo escape JSON được che hết. Che theo mẫu nên không bắt được secret không có tiền tố hay tên khoá nhận diện.

### `review-verify`

Mặc định review **theo commit**: `git diff --merge-base <base>` cộng `git log <base>..HEAD`, `args.base` mặc định `main`, không đọc working tree. Một bước `explorer` chạy trước, kiểm tra base resolve được và diff không rỗng, ghim SHA của HEAD và merge-base cho reviewer và verifier; base sai hoặc diff rỗng thì trả `{ status: "no_review", base, reason }` và không gọi reviewer. `args.scope` ghi đè phạm vi và bỏ qua bước kiểm tra. `args.reviewer` và `args.verifier` đặt provider/model/effort riêng.

Ba lượt chạy song song và báo **riêng ba trục**, không trộn: **chất lượng** (`findings`/`refuted`), **Spec** (`spec`, lấy từ `args.spec` hoặc issue/plan nhắc trong commit; không có thì `{ status: "no spec" }` và không gọi agent) và **adversarial** (`adversarial`). Adversarial có scope gate: bỏ khi diff ≤2 tệp, ≤30 dòng và không đụng auth, deps, schema; `args.adversarial` true/false ép chạy hoặc bỏ; với `args.scope` tự cấp (không có thống kê diff) chỉ chạy khi `args.adversarial=true`. Cả batch finding từ Medium trở lên của ba trục (ID spec tiền tố `S-`, adversarial `A-`) sang verifier, rồi adjudicate tất định vào `adjudication`: Accept khi verifier xác nhận hoặc Critical/High chưa kiểm chứng được; Reject khi bị bác bỏ; Defer cho Low và Medium chưa kiểm chứng (Low nằm trong `deferred`). Trục `status: failed` hoặc `no_review` là **chưa review xong**, không coi là sạch.

### `fix-bug`

`args.symptom` (bắt buộc), `args.scope`, `args.fixer`, `args.verifier`. Năm bước: dựng một lệnh đỏ tất định (`bug-fixer`); thu nhỏ repro và chụp baseline git; 3–5 giả thuyết kiểm song song bằng tối đa 4 `explorer` chỉ đọc; sửa bằng `bug-fixer` là writer duy nhất (regression RED→GREEN, thêm MUTATE→RED→RESTORE→GREEN cho auth, tiền, state machine, security; được commit, không push; tối đa 3 lần); verify chéo bằng `verifier` khác provider. Không dựng được lệnh đỏ, baseline hỏng, bản sửa chạm boundary chưa có quyết định hoặc sửa thất bại 3 lần thì trả `needs_decision` (id `loop-*` vào bước dựng loop, `fix-*` vào bước sửa); chạy tiếp bằng `resumeFromRunId`, args gốc và `args.decisions`, các bước chẩn đoán đã xong dùng cache.

### Script khác

- `security-audit` (`args.scope`, `args.base`, `args.scanner`, `args.verifier`): bước kiểm tra xác định stack và phạm vi (scope, rồi diff theo base, rồi toàn repo); bốn agent chỉ đọc song song (STRIDE, OWASP, dependency, secret); gom, dedupe theo vị trí và class, xếp Critical/High/Medium/Low; secret chỉ hiện 4 ký tự đầu và 2 ký tự cuối (agent chỉ trả `first4`, `last2`, `length`; script còn quét lại mọi trường văn bản); finding Medium trở lên qua verifier khác provider (batch ≤8). Không sửa; mỗi finding Accept có `suggestedFix` trỏ tới `fix-bug`. Phạm vi rỗng trả `{ status: "no_audit" }`.
- `predict-change` (`args.proposal`, `args.files`, `args.analyst`): kiểm tra đề xuất trước (mơ hồ hoặc ≥3 persona không đánh giá được thì `needs_decision`, id `predict-*`); năm persona độc lập chạy batch 4 + 1; gom đồng thuận/xung đột; mỗi xung đột (tối đa 3) có một vòng debate; verdict `GO`/`CAUTION`/`STOP` kèm rủi ro chính, với sàn tất định (blocker chưa giải quyết ⇒ STOP; rủi ro High hoặc persona phản đối ⇒ ít nhất CAUTION). Agent mặc định `planner`.
- `plan-redteam` (`args.plan`, `args.reviewer`, `args.verifier`): 2–4 reviewer theo số phase (1–2 → 2, 3–5 → 3, ≥6 → 4; plan một tệp theo độ dài), mỗi người một góc nhìn; dedupe, tối đa 15 finding (phần cắt ở `overflow`); finding High trở lên qua verifier khác provider; adjudicate Accept/Reject/Defer. Không sửa file plan; trả `proposedEdits`.
- `implement-verify` (`args.task`, `args.acceptance`, `args.base`, `args.implementer`, `args.tester`, `args.reviewer`): tối đa 3 vòng; `implementer` là writer duy nhất (commit theo `writer-rules.md`, không push) → `verifier` chạy test và typecheck trả output thô và exit code (đúng SHA đã commit) → `code-reviewer` review dải `base..SHA` (chỉ khi test xanh). Dừng khi test xanh và không còn finding Critical/High; quá 3 vòng, writer bị chặn boundary hoặc base sai thì `needs_decision` (id `impl-*`). Sàn proof là L2; reviewer báo phần nhạy cảm mà thiếu mutation thì vòng sau bắt buộc L3. Run 30 phút nên 3 vòng có thể hết giờ (run lỗi, không phải `needs_decision`): chạy tiếp bằng `resumeFromRunId`, commit đã tạo vẫn còn.

### `optimize-metric`

Gộp `alp-autoresearch` và `alp-loop`; **ghi** vào repo nên có ràng buộc riêng. Args: `metricCommand`, `direction` (`lower`|`higher`), `scope` (path/glob, bắt buộc), `iterations` (1–100), `guardCommand`, `perRun` (mặc định 5, tối đa 8), `minDelta` (ngưỡng nhiễu, mặc định 0), `logPath`, `branch`, `implementer`, `verifier`, `decisions` (id `opt-*`; câu hỏi theo vòng có hậu tố `-r<N>` để resume không làm mất cache các vòng trước). Giao thức, schema log 11 cột và cách xử lý nhiễu ở `implementer/references/optimize-loop.md`.

- **Preflight** (một `explorer`): cây sạch, không ở `main`/`master`/detached (hoặc `args.branch` để agent tạo nhánh khi cây sạch), đo baseline **hai lần** (output thô + số có trong output), guard xanh, log ngoài working tree. Không đạt thì `{ status: "no_run", reason }`. Hai lần đo lệch quá `minDelta` → `needs_decision` `opt-noisy`; guard đỏ ở baseline → `opt-guard`.
- **Mỗi vòng**: `implementer` đề xuất **một** thay đổi nguyên tử trong scope (không commit, không đo, không sửa lệnh đo/guard/test; thấy bảng log để không lặp lại) → `explorer` đo một lần → `explorer` chạy guard → quyết định. **Keep** khi tốt hơn baseline quá `minDelta`, guard xanh và một `verifier` khác provider đo lại khớp trong `minDelta` và cũng tốt hơn baseline; khi đó `implementer` commit đúng path của vòng (không push) và ghi log kèm SHA. **Discard**: `git restore --source=HEAD --staged --worktree -- <scope>`, xoá file mới của vòng, kiểm cây sạch; HEAD đổi hay cây không sạch sau discard thì `needs_decision` `opt-dirty`.
- **Log**: mặc định `utracode-optimize/<nhánh>.tsv` trong thư mục git (`git rev-parse --git-path`), ngoài cây nên không làm bẩn cây và không bị `git restore`. `args.logPath` nằm trong cây và không bị ignore thì `no_run`.
- **Dừng**: đủ `iterations`, 10 discard liên tiếp (`plateau`, đếm cả qua resume), implementer hết ý tưởng, token không đủ một vòng (`budget`), hoặc hết `perRun` thì `{ status: "continue", nextRound, resume }`: chạy lại với `resumeFromRunId` và **cùng args**. Vòng cache khi resume không tính vào `perRun` (nhận biết bằng `budget.spent()` không đổi, nên mỗi bước thật phải tốn token; agent không báo usage thì `perRun` không được áp). Preflight bị cache khi resume: sau `no_run` hoặc `opt-guard` hãy chạy mới. Mỗi vòng tối đa 5 agent nên `perRun` ≤ 8.
- Giới hạn: số đo là của agent, script chỉ kiểm số có trong output thô và bắt keep qua đo lại; thay đổi ngoài `scope` chỉ phát hiện bằng khớp path/glob đơn giản trên `git status` do agent trả, và phần ngoài scope không được tự khôi phục sau discard (`opt-dirty`).

### Lưu run và dọn dẹp

Mỗi run lưu bền trên máy chạy daemon tại `plugin-data/utracode/runs/<runId>/`: `run.json` (trạng thái), `steps.jsonl` (từng bước `agent()` đã xong, dùng cho resume), `result.json` (kết quả). Khi plugin hoặc daemon khởi động lại, run đang `running` được đánh dấu `interrupted`. Plugin dọn run cũ nhất trước, không bao giờ xoá run đang chạy, theo ba giới hạn: quá 7 ngày, quá 50 run, tổng quá 200 MiB.

### Kết quả workflow

Tin `[UtraCode]` báo hoàn thành chứa bản xem trước ngắn, đường dẫn tới `result.json` và dung lượng. Kết quả đầy đủ (tối đa 8 MiB) nằm trong tệp. Đọc phần còn lại bằng `read_workflow_result` với `runId`: mỗi đoạn tối đa 32 KiB kèm `nextOffset` (`null` khi hết); chỉ đọc được run `done` thuộc workspace hiện tại. Dùng công cụ này thay vì mở tệp trực tiếp để tránh hỏi quyền đọc ngoài workspace.

### Resume

Truyền `resumeFromRunId` vào `run_workflow` để chạy lại script (có thể đã sửa) và dùng lại các bước của run trước.

- Cache key của mỗi bước gồm prompt, `opts` yêu cầu (kể cả model dự phòng) và hash định nghĩa agent. Bước nào đổi prompt, opts hoặc `AGENT.md` thì chạy lại; các bước còn lại dùng kết quả cũ với 0 token. Kết quả báo số bước dùng cache và token tiết kiệm. Script rẽ nhánh theo `budget.spent()`/`budget.remaining()` có thể đi đường khác khi resume vì bước cache tốn 0 token.
- Chỉ người tạo run hoặc tổ tiên của họ resume được, trong cùng workspace; Main resume được run do Worker của nó tạo.
- Run cũ còn chạy thì plugin tự hủy và chờ nó dừng hẳn rồi mới resume (run cũ ghi `aborted` với lỗi "Bị huỷ để resume bởi run <id>."; người tạo run cũ, nếu khác người resume, nhận tin báo). Không xác nhận được run cũ đã dừng thì từ chối.
- Lỗi lưu run (tạo thư mục, dọn run cũ) trả về agent gọi `run_workflow` dưới dạng lỗi. Run mới có `runId` mới; run cũ giữ nguyên cho tới khi bị dọn.
