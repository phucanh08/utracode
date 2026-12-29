# Workflow và agent đi kèm

Kiến trúc nạp và chạy: [architecture.md](architecture.md).

## Workflow hướng dẫn (`.utracode/workflows/<id>.md`)

Frontmatter: `description`, `agent` (lead), `team` (tuỳ chọn). Main hoặc Worker đọc qua `read_workflow`; `create_worker` với `workflow` gắn workflow vào Worker.

| Workflow | Lead | Việc |
|---|---|---|
| `clarify-task` | `planner` (khai báo) | **Main tự chạy**, hỏi người dùng trực tiếp: Task Contract 6 ô, mỗi vòng ≤5 câu kèm đáp án đề xuất, chưa đủ ô thì không giao writer. `mainInstructions` có một dòng trỏ tới nó |
| `brainstorm` | `planner` | Phần hỏi mở đầu do Main làm (như `clarify-task`); Worker scout code và docs, đưa 2–3 phương án có trade-off, tranh luận rồi chốt (`[CẦN QUYẾT ĐỊNH]` khi người dùng chưa chọn). **Cấm triển khai**; kết thúc bằng một báo cáo và hỏi có chuyển sang `plan-changes` không |
| `research` | `explorer` | Chỉ nguồn gốc (docs chính thức, source, spec), tối đa khoảng 5 lượt tìm, trích nguồn từng ý. `explorer` không có Write/Edit nên lead trả nội dung báo cáo, `doc-writer` ghi vào `plans/reports/` của repo đích khi brief yêu cầu lưu (lead gọi như member, hoặc Main giao sau) |
| `explore-codebase` | `explorer` | Ước lượng quy mô, chia vùng thư mục không chồng nhau cho tối đa 4 `explorer` song song, ba mức sâu Quick/Standard/Deep; trinh sát chống làm lại (local → upstream → docs đúng version); trả brief 6 ô gắn nhãn evidence + *Relevant files* + *Unresolved questions* |
| `plan-changes` | `planner` (chỉ đọc) | Scope challenge (EXPANSION/HOLD/REDUCTION), chẻ lát dọc có blocking edge (refactor rộng: expand → migrate → contract), Now/Next/Later với writer lease (mỗi checkout một writer), `[CẦN QUYẾT ĐỊNH]` khi ≥3 item hoặc chạm boundary; đầu vào có thể là log CI |
| `implement-feature` | `implementer` | Gate plan và tiêu chí nghiệm thu trước khi code, vòng test → debug, review tối đa 3 vòng, sync-back, đóng plan vào docs (quyết định còn hiệu lực sang `docs/decisions`) |
| `write-tests` | `test-writer` | Kịch bản biên 12 chiều, chốt seam, làm lát dọc |
| `refactor-code` | `refactorer` | Refactor giữ hành vi |
| `code-review` | `code-reviewer` | Review theo hai trục tách riêng (Spec: MISSING/EXTRA/WRONG kèm dòng spec; Chất lượng: chuẩn repo trước, smell baseline Fowler sau) cộng adversarial có scope gate, rồi một batch finding từ Medium trở lên sang `verifier` khác provider |
| `commit-changes` | `implementer` | Gom commit theo ý định trong owned scope, quét secret (nội dung đã stage và dải commit), kiểm return code, trả candidate `base..head`; chỉ push khi brief cấp |
| `prepare-pull-request` | `pr-writer` | Diff `origin/base...origin/head`, quét secret, thân PR gồm Summary/Evidence/Merge Danger và trạng thái push |
| `ship-pr` | `implementer` | Preflight → merge target → test (đỏ thì dừng) → `review-verify` (mỗi finding Critical/High: sửa / bỏ qua / báo nhầm) → kiểm docs/ADR → commit → push (khi Main cấp) → PR |
| `update-documentation` | `doc-writer` | Bốn mode init/update/migrate/summarize (init dựng bộ khung AGENTS.md/CLAUDE.md/docs/decisions khi repo chưa có quy ước; update áp luật viết docs và giữ bảng chỉ mục; migrate chuyển docs repo cũ sang bộ khung bằng bảng ánh xạ cũ→mới, xoá tệp cũ chỉ sau `[CẦN QUYẾT ĐỊNH]`), đọc song song tối đa 5 reader theo số tệp hoặc LOC, kiểm cỡ tệp và link; không viết code; kích hoạt nhanh bằng `/docs-init`, `/docs-update`, `/docs-migrate` ([architecture.md](architecture.md#slash-command)) |
| `retro` | `doc-writer` | Mode sprint (metric git: commit, LOC, hotspot, churn; không bịa số, thiếu thì `N/A`) mode session (đề xuất cải thiện môi trường của agent, xếp theo mức nghiêm trọng) và mode cơ chế (đọc N run workflow gần nhất qua `read_workflow_result`, thống kê Accept/Reject/Defer theo trục reviewer/verifier/adversarial và số lần verifier lật kết luận, đề xuất giữ/bỏ cơ chế kèm cảnh báo mẫu nhỏ; không tự sửa) |

Đã chủ động bỏ `deploy` và `bootstrap-project` (không đưa vào bộ workflow đi kèm).

Workflow có `team`: `implement-feature` (4), `prepare-pull-request`, `ship-pr` (3 mỗi cái), `code-review`, `brainstorm` (2 mỗi cái), `explore-codebase`, `research`, `update-documentation` (1 mỗi cái). `teamInstructions` ghi tối đa ba vòng review → sửa.

## Danh sách workflow script (`.utracode/workflows/<id>.workflow.js`)

Chạy bằng `run_workflow` trong sandbox; chi tiết ở [Workflow script](#workflow-script).

| Script | Việc |
|---|---|
| `review-verify` | Review theo commit, ba trục, verifier khác provider |
| `fix-bug` | Chẩn đoán có kỷ luật rồi sửa (thay cho `fix-bug.md` cũ) |
| `security-audit` | STRIDE, OWASP, dependency, secret; chỉ đọc |
| `predict-change` | Năm persona dự báo tác động của một đề xuất |
| `plan-redteam` | 2–4 reviewer phản biện một plan |
| `implement-verify` | Vòng implement → test → review tối đa 3 vòng |
| `optimize-metric` | Vòng tối ưu một metric đo được (ghi vào repo) |

## Agent

12 thư mục trong `.utracode/agents/`: `bug-fixer`, `code-reviewer`, `doc-writer`, `explorer`, `implementer`, `planner`, `pr-writer`, `refactorer`, `test-writer`, `verifier`, `workflow-maker` và `worker` (mẫu cho Worker động, không có mặc định). `explorer` và `planner` bị cấm Write/Edit; `verifier` và `code-reviewer` chỉ có Read, Grep, Glob, Bash. Agent chỉ đọc không có Candidate trong handoff.

## Quy ước chung

- **Brief giao Worker**: Objective · Premise (ràng buộc có nguồn tách khỏi lựa chọn đang dùng) · Owned scope · Excluded · Authority · Concurrency (`read-only`/`exclusive-writer`, mỗi checkout một writer) · Verification · Handoff contract. Mẫu ở `workflow-maker/references/workflow-template.md`; `mainInstructions` nhắc các trường này.
- **Handoff 6 ô**: Outcome · Candidate · Scope · Verification · Unknown/risk · Ownership. Worker chỉ đọc bỏ Candidate. Với workflow `.md`, ba mục Kết luận / Kết quả / Kiểm chứng chính là handoff.
- **Quyền commit và push**: Worker (writer) được commit trong owned scope, chỉ stage đúng path (không `git add -A`), kiểm return code trước khi lấy SHA, không amend SHA đã bàn giao. **Push và mở PR từ xa chỉ khi brief của Main cấp rõ**; `mainInstructions` yêu cầu Main kiểm candidate (`git cat-file -e`, `git show --stat`) và chỉ giao một writer mỗi checkout. Chi tiết (commit gate, proof L1–L3, oracle độc lập) ở `implementer/references/writer-rules.md`.
- **Bằng chứng**: bug fix và feature có contract cần RED → GREEN (L2); auth, tiền, state machine, security cần thêm MUTATE → RED → RESTORE → GREEN (L3). Expected lấy từ spec/contract/bug report, không lấy từ output hiện tại; cấm nới assertion, xoá/skip test, update snapshot mù. Không tự nghiệm thu.
- **Plan và docs**: plan/report ghi vào `plans/` là tạm (gitignore). Trước khi đóng plan, quyết định còn hiệu lực sang `docs/decisions/` và doc sai được sửa tại chỗ (`implement-feature` bước 6, `ship-pr` bước 3, dòng *Docs impact* của `plan-changes`); luật viết docs ở `docs-modes.md` và [AGENTS.md](../AGENTS.md#luật-viết-docs). Workflow đọc `AGENTS.md` và bảng docs trước, `CLAUDE.md` là fallback.
- **Nhãn evidence** (`explorer`): Local / Upstream / Docs (kèm version) / Inference; Unknown là kết quả hợp lệ.

### Cần quyết định của người dùng

- Câu hỏi cần trước khi làm do **Main tự hỏi** (`clarify-task`, phần mở đầu của `brainstorm`).
- Worker cần quyết định giữa chừng kết thúc lượt bằng khối `[CẦN QUYẾT ĐỊNH]` đứng đầu dòng (câu hỏi và các lựa chọn). Hướng dẫn nằm sau đoạn bàn giao, không đổi `workerHandoff` để hook nhận diện profile cũ. Tin báo hoàn thành của Worker được làm nổi bật; Main hỏi người dùng rồi chuyển câu trả lời bằng `send_agent_prompt`.
- Script bắt buộc người dùng quyết định thì `return { status: "needs_decision", questions: [...] }` và kết thúc, không chặn chờ. Tin `[UtraCode]` ghi rõ "CẦN QUYẾT ĐỊNH". Main hỏi người dùng rồi chạy lại `run_workflow` với cùng `name`/`scriptPath`, `resumeFromRunId`, args gốc (run không lưu args) và thêm `args.decisions`; các bước đã xong dùng cache (xem [Resume](architecture.md#resume)).

## Workflow script

Main và Worker tầng 1 dùng `run_workflow`. Truyền `name` (tìm `.utracode/workflows/<name>.workflow.js` trong thư mục làm việc, rồi host, rồi bản đi kèm) hoặc `scriptPath`, cùng `args` (JSON), `budget.maxTokens` và `resumeFromRunId`. Plugin trả `runId` ngay sau khi nạp script rồi gửi kết quả qua tin `[UtraCode]`.

Script bắt đầu bằng `export const meta = { name, description, phases: [{ title, detail }] }` (`detail` tuỳ chọn). Hỗ trợ `await` và `return` ở cấp cao nhất, cùng `agent(prompt, { provider, model, effort, label, phase, schema, agentType, timeoutMs })`, `parallel(thunks)`, `pipeline(items, ...stages)`, `phase(title)`, `log(msg)`, `budget.spent()`, `budget.remaining()`. `agent()` dùng mặc định của `agentType`; truyền `provider`/`model`/`effort` để ghi đè (hoặc `model` dạng `provider/model`). `model` là tên dòng hoặc ID đầy đủ, xem [architecture.md](architecture.md#provider-model-và-effort). Agent không có mặc định mà thiếu hoặc sai cấu hình thì bước trả `null` và ghi hướng dẫn vào log. Stage của `pipeline` nhận `(prev, item, index)`. Lỗi của một item hay thunk cho kết quả `null`. Runner ghi lại mọi bước lỗi (`agent()` trả `null`, thunk của `parallel` hay stage của `pipeline` ném lỗi) và đưa vào kết quả run: nếu script trả object thì thêm `failedSteps: [{ step, reason }]` (không giới hạn số bản ghi; tin IPC chỉ mang tối đa 200 bản đầu kèm tổng số) và hạ `status` từ `done` hoặc không có status xuống `partial`; status khác (`failed`, `needs_decision`, `no_review`, kết quả riêng của script) giữ nguyên. Quyết định (S-SPEC-05, người dùng chọn giữ nguyên): kết quả không phải object (`null`, chuỗi, mảng) KHÔNG bị bọc và không có `status`; bước lỗi chỉ được báo qua dòng "CÓ BƯỚC LỖI" kèm tên bước trong tin hoàn thành, vì bọc sẽ đổi hợp đồng của script tự viết. Mỗi kết quả `null` hay ngoại lệ của một thunk/stage trong `parallel`/`pipeline` tự ghi đúng một bản `parallel[i]`/`pipeline[i]`, kể cả khi các nhóm chạy chồng hoặc lồng nhau: **có thể trùng** với bản của `agent()` lỗi bên trong thunk (hoặc của nhóm con), **không bao giờ mất**. `partial` nghĩa là "từng có bước lỗi", kể cả khi bước đó đã được script thử lại thành công; xem `failedSteps`. Các script đi kèm không còn `return null` khi mọi bước lỗi: `review-verify`, `plan-redteam`, `predict-change`, `security-audit` trả `{ status: "failed", reason }`. Sandbox không chạy shell: bước cần lệnh git/test dùng `agent()` rẻ (`explorer`) và trả output thô theo schema.

Giới hạn mỗi run: 4 agent đồng thời, 50 lượt khởi tạo agent, mặc định 2 triệu token (kiểm theo lượt đã kết thúc), tối đa 30 phút; mỗi agent mặc định tối đa 10 phút. Kết quả theo handoff 6 ô (`outcome`, `candidate`, `scope`, `verification`, `unknownRisk`, `ownership`) trừ khi ghi khác. Với các script có `args.<role>` (provider/model/effort cho từng bên), hai bên cùng provider thì script báo lỗi trước khi gọi agent (trừ khi chỉ còn một provider bật).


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
