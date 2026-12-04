# UtraCode

UtraCode điều phối nhiều agent theo vai trò cho Paseo. Plugin không cài profile agent lên host: agent do plugin định nghĩa được `create_worker` dùng trực tiếp.

- **Worker** là mẫu vai trò dùng khi tạo agent động qua `create_worker`. Worker tầng 1 và 2 có thể dùng công cụ `create_worker` để tạo Worker con trong cùng workspace. Worker tầng 3 trực tiếp xử lý phần việc.
- **WorkFlow Maker** ưu tiên thư mục workflow theo quy ước của kho mã, mặc định là `.utracode/workflows/`. Khi repo chưa có workflow phù hợp, agent có thể đọc bộ workflow đi kèm plugin và workflow tuỳ chỉnh trên host qua `read_workflow` và trả tham chiếu cho Main.

Khi được giao tìm hoặc tạo workflow, Main dùng `create_workflow_maker` để khởi chạy một agent con hiển thị trong cùng workspace và nhận kết quả từ agent đó.

Workflow có thể khai báo `agent` làm lead và `team` làm roster member. Lead nhận roster trong handoff và gọi member khi cần theo mô hình Main → lead → member → trợ lý của member. Các workflow mặc định có team là `implement-feature`, `prepare-pull-request` và `code-review`. `fix-bug` là workflow script (`fix-bug.workflow.js`), không còn là workflow hướng dẫn có team. `implement-feature` dùng để triển khai tính năng mới hoặc thay đổi hành vi có chủ đích. `code-review` review theo hai trục tách riêng (Spec: MISSING/EXTRA/WRONG kèm dòng spec; Chất lượng: chuẩn repo trước, smell baseline Fowler sau) cộng adversarial có scope gate, rồi gửi một batch finding từ Medium trở lên cho verifier dùng provider khác với reviewer. `implement-feature` có gate plan và tiêu chí nghiệm thu trước khi code, vòng test → debug, review tối đa 3 vòng và sync-back. `write-tests` mở đầu bằng kịch bản biên 12 chiều, chốt seam rồi làm lát dọc. `plan-changes` (lead `planner`, chỉ đọc) chạy scope challenge (EXPANSION/HOLD/REDUCTION), chẻ lát dọc có blocking edge (refactor rộng: expand → migrate → contract), xếp Now/Next/Later với writer lease (mỗi checkout một writer) và báo `[CẦN QUYẾT ĐỊNH]` khi ≥3 item hoặc chạm boundary; đầu vào có thể là log CI. `clarify-task` do **Main tự chạy** (đọc qua `read_workflow`, hỏi người dùng trực tiếp, không giao Worker): Task Contract 6 ô, mỗi vòng ≤5 câu kèm đáp án đề xuất, chưa đủ ô thì không giao writer; `mainInstructions` có một dòng trỏ tới nó. `commit-changes` gom commit theo ý định trong owned scope, quét secret, kiểm return code, trả candidate `base..head`, chỉ push khi brief cấp. `prepare-pull-request` lấy diff `origin/base...origin/head`, quét secret, thân PR gồm Summary/Evidence/Merge Danger và trạng thái push. `ship-pr` chạy preflight → merge target → test (đỏ thì dừng) → `review-verify` (mỗi finding Critical/High: sửa / bỏ qua / báo nhầm) → commit → push (khi Main cấp) → PR. `planner` có references `scope-challenge.md`, `plan-template.md`, `replan-triggers.md`; `pr-writer` có `pr-template.md`. `teamInstructions` ghi tối đa ba vòng review → sửa.

Quy trình làm việc: với mỗi task, Main gọi `create_workflow_maker` để tìm hoặc tạo workflow phù hợp. Workflow khai báo agent lead và team. Main (hoặc lead) dùng `create_worker` để dựng Worker từ định nghĩa agent của plugin (repo, rồi bản tuỳ chỉnh trên host, rồi bản đi kèm). Agent có thể khai báo provider, model và effort mặc định trong `AGENT.md`; nếu không, Main hoặc Worker chọn ở từng lần gọi. Không có gì được gắn vào profile của host. Agent chuyên trách tạo qua `create_worker` bắt đầu ở tầng 1.

Phiên bản trước của plugin từng cài agent thành profile trong cấu hình host. Plugin không còn cài hay đồng bộ profile. Tab **Agents** hiện nút **Gỡ profile UtraCode cũ khỏi host** khi phát hiện các profile đó (xem bên dưới).

## Tuỳ chỉnh workflow và agent

Màn **Settings → Plugins → UtraCode** có hai tab: **Workflows** và **Agents**. Hai tab quản lý định nghĩa của plugin (tab Agents có thêm khối **Provider tạm tắt**, xem bên dưới) và cho phép liệt kê, xem, tạo, sửa và xoá workflow và agent chuyên trách. Trên màn rộng, danh sách nằm cạnh form chi tiết. Trên điện thoại hoặc cửa sổ hẹp, bấm một mục để mở form và dùng nút quay lại để về danh sách.

- **Workflows** quản lý workflow hướng dẫn (`<id>.md`, gồm mô tả, agent lead, team và nội dung Markdown) và workflow script (`<id>.workflow.js`). Script được kiểm tra bằng cùng bộ kiểm tra `meta` mà `run_workflow` dùng trước khi lưu. Agent lead và member phải là agent có trên host.
- **Agents** quản lý ID, tên hiển thị, ghi chú, mode (`default`, `auto`, `bypass`), provider/model/effort mặc định, danh sách công cụ được dùng (`tools`), danh sách công cụ bị cấm và system prompt. ID `worker` được plugin dùng riêng cho Worker động. Mỗi công cụ nằm trên một dòng. Khi host còn profile do plugin cài trước đây, tab hiện nút **Gỡ profile UtraCode cũ khỏi host**. Một profile chỉ bị gỡ khi ID thuộc tập agent của plugin (bản đi kèm, bản tuỳ chỉnh, `workflow-maker`, cùng `worker`, `utracode-worker`, `utracode-lead`) và system prompt mang dấu hiệu do plugin sinh ra: bắt đầu bằng tiêu đề cùng đoạn mở đầu của prompt định nghĩa, hoặc chứa đoạn handoff của plugin. Profile trùng ID nhưng prompt khác được giữ nguyên và tab ghi rõ lý do. Profile khác của bạn không bị đụng tới.

Mỗi mục có nhãn nguồn:

- **Mặc định** là bản đi kèm plugin và chỉ đọc. Dùng **Nhân bản** để tạo bản tuỳ chỉnh. Giữ nguyên ID để ghi đè bản mặc định, hoặc đổi ID để tạo mục mới.
- **Tuỳ chỉnh** là bản lưu trên host. Bản trùng ID với bản mặc định có nút **Khôi phục mặc định** để xoá bản tuỳ chỉnh. Các bản khác có nút **Xoá**. Cả hai thao tác đều hỏi xác nhận.
- **Repo** là tệp trong `.utracode/` của một workspace và chỉ đọc trong Settings. Chọn workspace ở mục **Lớp repo** để xem lớp này.

Bản tuỳ chỉnh được lưu trên máy chạy daemon, trong `plugin-data/utracode/` dưới daemon home (`$PASEO_HOME`, mặc định `~/.paseo`), và dùng chung cho mọi client kết nối tới host đó. Cấu trúc thư mục giống `.utracode/` của repo: `workflows/<id>.md`, `workflows/<id>.workflow.js` và `agents/<id>/AGENT.md`. Mỗi tệp tối đa 128 KiB. ID phải là slug viết thường dài tối đa 64 ký tự. Plugin không đọc hoặc ghi qua liên kết tượng trưng trong các thư mục này. Dữ liệu này không bị xoá khi gỡ plugin và không gửi ra ngoài host.

Khi nạp workflow hoặc agent, plugin ưu tiên theo thứ tự repo, bản tuỳ chỉnh trên host, rồi bản đi kèm:

- `create_worker` với `agent` tìm `.utracode/agents/<id>/AGENT.md` trong thư mục làm việc của agent gọi, rồi tới host và bản đi kèm. Agent trong repo không được dùng mode `bypass`.
- `create_worker` với `workflow` là tham chiếu `utracode:<id>` dùng bản tuỳ chỉnh trên host rồi tới bản đi kèm. ID không kèm tiền tố tìm `.utracode/workflows/<id>.md` trong repo trước. Đường dẫn tệp vẫn được đọc từ repo như trước.
- `run_workflow` với `name` tìm script trong repo, rồi tới host và bản đi kèm. Tham chiếu `utracode:<name>` bỏ qua repo. `agentType` trong script theo cùng thứ tự với `agent`.
- `read_workflow` và danh mục gửi cho WorkFlow Maker gồm cả workflow tuỳ chỉnh trên host. Nếu `workflow-maker` có bản tuỳ chỉnh, `create_workflow_maker` dùng bản đó.

### References của agent

Agent có thể kèm thư mục `references/` (ví dụ `workflow-maker/references/`, kể cả thư mục con tới 3 cấp, tối đa 100 tệp). Nội dung không được nhúng vào system prompt. `create_worker` chỉ chèn **danh sách tên tệp** kèm hướng dẫn gọi tool `read_agent_reference` (tham số `agent`, `path`; bỏ `path` để liệt kê), đăng ký cạnh `read_workflow`. Thứ tự tra cứu như `AGENT.md`: `.utracode/agents/<id>/references/` trong repo, rồi `plugin-data/utracode/agents/<id>/references/` trên host, rồi bản đi kèm. Lớp đầu tiên có tệp thắng trọn gói, nên danh sách và nội dung luôn cùng một lớp. Giữ giới hạn 128 KiB mỗi tệp, từ chối liên kết tượng trưng và đường dẫn thoát khỏi `references/`. Bản đi kèm do `scripts/sync-agents.mjs` đóng gói vào `server/agent-references.generated.ts`. Settings chưa có UI cho references.

### Cần quyết định của người dùng

- Script bắt buộc người dùng quyết định thì `return { status: "needs_decision", questions: [...] }` và kết thúc. Tin `[UtraCode]` báo hoàn thành ghi rõ "CẦN QUYẾT ĐỊNH". Main hỏi người dùng rồi chạy lại `run_workflow` với cùng `name`/`scriptPath`, `resumeFromRunId`, args gốc (run không lưu args) và thêm `args.decisions`; các bước đã xong dùng cache (xem Resume).
- Worker cần quyết định giữa chừng thì kết thúc lượt bằng khối `[CẦN QUYẾT ĐỊNH]` đứng đầu dòng (câu hỏi và các lựa chọn; hướng dẫn nằm sau đoạn bàn giao, không đổi `workerHandoff` để hook nhận diện profile cũ). Tin báo hoàn thành của Worker được làm nổi bật; Main hỏi người dùng rồi chuyển câu trả lời bằng `send_agent_prompt`.

Một bản tuỳ chỉnh hoặc bản trong repo bị lỗi định dạng được đánh dấu **Lỗi** trong danh sách. Công cụ dùng tới mục đó trả lỗi thay vì âm thầm quay về bản mặc định. Bản lỗi ở lớp bị che khuất không ảnh hưởng tới lớp đang có hiệu lực. Workflow trên host có agent lead đã bị xoá cũng trả lỗi khi dùng với `create_worker`, trừ khi truyền `agent`. Tệp Markdown không có YAML metadata trong `.utracode/workflows/` của repo được bỏ qua.

Plugin yêu cầu Paseo 0.18.2 trở lên và hỗ trợ điều phối với Codex hoặc Claude. Số tầng được lưu trong metadata của Worker và được kiểm tra khi dùng `create_worker`. Các agent Paseo thông thường không có metadata tầng.

## Tạo Worker

Gọi `create_worker` với `title` và `task`. Có thể truyền thêm `workflow`, `agent`, `fork` và `provider`, `model`, `effort`. Để chọn vai trò, plugin ưu tiên `agent`, rồi đến trường `agent` trong workflow. Vai trò cung cấp hướng dẫn, mode, giới hạn công cụ và model mặc định.

### Provider, model và effort

Agent có thể đặt `provider`, `model` và `effort` mặc định trong `AGENT.md`. Cả 11 agent đi kèm đều có mặc định, ví dụ `explorer` dùng `claude/claude-haiku-5-5` (low), `verifier` dùng `codex/gpt-6.2-sol` (medium), `code-reviewer` và `planner` dùng `claude/claude-opus-5-5` (high). Thứ tự áp dụng:

- Tham số truyền vào `create_worker` hoặc `agent()` thắng mặc định. Nên ghi đè khi người dùng yêu cầu model cụ thể hoặc bên gọi tự chọn khác.
- Mặc định chỉ áp khi cùng provider với lựa chọn. Ghi đè sang provider khác thì phải truyền cả `model` và `effort`.
- Worker động và agent không có mặc định cần `provider` và `model`. Worker động có thể bỏ trống `effort` nếu model hỗ trợ `medium`.
- Plugin tra danh sách model và effort trên host, lưu cache 5 phút và trả các lựa chọn hợp lệ khi thiếu hoặc sai.

Kiểm chứng chéo: chọn provider khác bên tạo kết quả. Trong `utracode:review-verify`, reviewer mặc định chạy Claude và verifier mặc định chạy Codex. Nếu bên gọi không truyền rõ provider cho verifier mà provider mặc định hoặc dự phòng trùng provider reviewer thực tế, plugin tự chuyển verifier sang provider còn lại (model mặc định của provider đó, theo cơ chế model dự phòng). Nếu provider còn lại không khả dụng (vd hết quota), verifier chạy cùng provider với reviewer, ghi log và thêm trường `verification` vào kết quả ("Kiểm chứng cùng provider ...") thay vì báo lỗi. Nếu bên gọi truyền rõ provider của verifier trùng reviewer thì vẫn báo lỗi, trừ khi chỉ còn một provider được bật (xem **Provider tạm tắt**).

Khi **model mặc định** của agent không dùng được (model không tồn tại, provider không khả dụng hoặc hết quota), plugin tự chọn model khác, ưu tiên cùng provider rồi tới provider còn lại, giữ effort nếu hợp lệ, và ghi thông báo vào kết quả. Model do bên gọi truyền rõ không được thay thế tự động: sai thì trả lỗi kèm các lựa chọn hợp lệ. Trong `agent()` của workflow script, nếu bước chạy bị rate limit, quota hoặc quá tải thì chạy lại một lần với model dự phòng (tôn trọng giới hạn agent, token và thời gian của run; bước verifier không chuyển sang provider của reviewer). Với Worker tạo qua `create_worker`, nếu bị limit lúc đang chạy, plugin chỉ báo Main kèm gợi ý model, không tự tạo lại.

### Provider tạm tắt

Tab **Agents** có khối **Provider tạm tắt** (mỗi provider một nút bật/tắt). Danh sách `disabledProviders` (vd. `["codex"]`) lưu trong `settings.json` dưới `plugin-data/utracode/` trên host, đọc mỗi lần chọn model nên có hiệu lực ngay, không cần sửa code hay khởi động lại. Không tắt được mọi provider: lưu danh sách tắt hết bị từ chối, và nếu tệp bị sửa tay thành tắt hết hoặc hỏng thì runtime coi như không tắt gì.

- Provider **mặc định** (từ `AGENT.md` hoặc mặc định của Worker/WorkFlow Maker/fork) bị tắt: tự chuyển sang provider còn lại bằng cơ chế model dự phòng (model mặc định của provider đó, giữ effort nếu hợp lệ) và ghi thông báo "Đã dùng X thay cho Y vì provider Y đang tạm tắt". Áp dụng cho `create_worker`, `create_workflow_maker` và `agent()` trong script; cơ chế gợi ý model dự phòng khi bị rate limit cũng bỏ qua provider tắt.
- Provider hoặc model **truyền rõ** (kể cả dạng `provider/model`) thuộc provider tắt: báo lỗi "Provider ... đang tạm tắt", kèm provider còn bật và hướng dẫn `list_models`.
- **Kiểm chứng chéo**: `excludedProvider` (provider của bên tạo kết quả) vẫn áp dụng. Nếu provider khác duy nhất bị tắt, bước kiểm chứng chạy **cùng provider, khác model** với bên tạo kết quả (`excludedModel`; nếu provider chỉ có một model thì dùng cùng model và ghi rõ). Kết quả bước (khi `includeProvider`) có `sameProviderVerification: true`, log của run có dòng `sameProviderVerification: ...`, và script ghi vào `unknownRisk`/`verification` như trường hợp provider khác hết quota. Provider khác hết quota nhưng không bị tắt giữ hành vi cũ (cùng provider, model có thể trùng). Chọn rõ provider verifier trùng provider bên tạo kết quả chỉ được phép khi chỉ còn một provider bật; model cũng không được trùng.
- Script có biến toàn cục `enabledProviders` (mảng provider còn bật, đóng băng). `review-verify`, `fix-bug`, `security-audit`, `plan-redteam` và `implement-verify` chỉ báo lỗi "hai provider chọn rõ trùng nhau" khi `enabledProviders.length > 1`, nên bật lại provider thì lỗi quay lại như cũ. `predict-change` không có ràng buộc này.
- Kết quả `agent()` với `includeProvider` nay là `{ provider, model, value }` (thêm `model`) để script biết model của bên tạo kết quả.
- Giới hạn: `enabledProviders` của script chụp một lần khi run bắt đầu, còn resolver đọc lại cấu hình ở mỗi `agent()`; đổi cấu hình giữa run (hoặc resume sau khi đổi) có thể làm bước verifier báo lỗi provider trùng và coi như chưa kiểm chứng. Dòng nhắc trong system prompt chỉ tính lúc mở phiên nên có thể cũ nếu đổi cấu hình sau đó (chọn nhầm provider tắt vẫn nhận lỗi kèm lựa chọn). Khi có nhiều bên tạo kết quả chạy trên các model khác nhau, `excludedModel` chỉ lấy model của bên đầu tiên.
- `mainInstructions` và lời nhắc của Worker có thêm một dòng "Provider đang tạm tắt: ... Chỉ dùng ..." khi có provider tắt, để Main và Worker không truyền nhầm.

Mode `auto` của vai trò tương ứng với `auto-review` trên Codex và `auto` trên Claude. Tiêu đề Worker động hiển thị model đã chọn.

### Giới hạn công cụ (`tools`)

`tools` trong `AGENT.md` là allowlist công cụ built-in; bỏ trống nghĩa là dùng mọi công cụ. `disallowedTools` cấm thêm.

- **Claude**: plugin chặn bằng `disallowedTools` = built-in của Claude Code − `tools` − ToolSearch ∪ `disallowedTools`. Plugin KHÔNG gửi khoá `tools`, vì Paseo 0.18.2 từ chối (`Unrecognized key: "tools"`). Công cụ MCP (`mcp__*`) không nằm trong phép trừ nên không bị ảnh hưởng. Claude chặn bằng danh sách built-in cố định trong plugin (`claudeBuiltInTools`, `shared/profiles.ts`): built-in mới của Claude Code cần bổ sung vào hằng này. **Codex**: không có cơ chế chặn, chỉ có lời nhắc trong prompt.
- **ToolSearch luôn được phép**, kể cả khi không nằm trong `tools`: plugin không đưa nó vào `disallowedTools` (trừ khi `disallowedTools` ghi rõ ToolSearch). Nó chỉ nạp schema công cụ MCP của Paseo như `create_worker`, `read_workflow`, `read_workflow_result`; quyền dùng thật vẫn theo từng công cụ. Các built-in khác, như `Skill`, vẫn bị chặn nếu không có trong `tools`.
- **Codex** không có cơ chế chặn tương đương: plugin chỉ thêm lời nhắc vào system prompt, nên đây là hướng dẫn chứ không phải rào chắn.

### Fork

`create_worker` với `fork: true` cho Worker con nhận phần hội thoại gần nhất của agent gọi (người dùng, agent và trạng thái công cụ, cũ → mới) làm tệp đính kèm, tối đa 100 KiB và mỗi mục tối đa 8 KiB, phần cũ hơn bị lược.

- Mặc định Worker con kế thừa provider, model và effort của agent gọi. Chỉ sang provider khác khi truyền rõ `provider` (kèm `model`, `effort`).
- Không dùng kèm `agent` hoặc `workflow`: fork luôn là Worker động.
- Rủi ro: nội dung hội thoại được gửi nguyên văn tới provider của Worker con, nên khi truyền sang provider khác thì phần hội thoại này (kể cả thông tin nhạy cảm đã xuất hiện) cũng được gửi sang đó. Plugin chưa lọc nội dung.

Mỗi tin `[UtraCode]` có `messageId` và được ghi vào metadata của agent nhận trước khi xếp hàng. Lead chỉ báo hoàn thành khi các member đã gửi kết quả, các run đã dừng và timeline xác nhận mọi tin đang chờ thuộc lượt đã kết thúc. Danh sách tin đang chờ được khôi phục sau khi reload plugin.

## Workflow script

Main và Worker tầng 1 dùng `run_workflow` khi có script workflow phù hợp. Chọn `name` để tìm `.utracode/workflows/<name>.workflow.js` trong thư mục làm việc, script tuỳ chỉnh trên host, hoặc dùng tên đi kèm `utracode:review-verify` và `utracode:fix-bug`. Có thể truyền `scriptPath`, `args` dạng JSON, `budget.maxTokens` và `resumeFromRunId`. Plugin trả `runId` ngay sau khi nạp script, rồi gửi kết quả về agent gọi qua tin `[UtraCode]`.

Đặt `export const meta = { name, description, phases: [{ title, detail }] }` ở đầu script. `detail` là tùy chọn. Script hỗ trợ `await` và `return` ở cấp cao nhất, cùng các hàm `agent(prompt, { provider, model, effort, label, phase, schema, agentType, timeoutMs })`, `parallel(thunks)`, `pipeline(items, ...stages)`, `phase(title)`, `log(msg)`, `budget.spent()` và `budget.remaining()`. `agent()` dùng provider, model và effort mặc định của `agentType`; truyền `provider`, `model`, `effort` để ghi đè, hoặc ghi `model` theo dạng `provider/model`. Khi agent không có mặc định mà thiếu cấu hình, hoặc cấu hình sai, bước agent trả `null` và ghi hướng dẫn vào log của kết quả run. Mỗi item đi qua các stage của `pipeline` ở tốc độ riêng. Một stage nhận `(prev, item, index)` với `prev` ban đầu là item. Lỗi của một item hay một thunk cho kết quả `null`.

Mỗi run có tối đa 4 agent đồng thời, 50 lượt khởi tạo agent và mặc định 2 triệu token. Ngân sách được kiểm tra theo mức dùng của các lượt đã kết thúc. Một run tối đa 30 phút và mỗi agent mặc định có tối đa 10 phút. Với `utracode:review-verify`, có thể truyền `args.reviewer` và `args.verifier` với `provider`, `model` và `effort` để ghi đè mặc định của từng bên. Hai provider hiệu lực phải khác nhau (trừ khi chỉ còn một provider bật, xem **Provider tạm tắt**). `utracode:review-verify` mặc định review theo commit: `git diff --merge-base <base>` cộng `git log <base>..HEAD`, với `args.base` mặc định `main`, không đọc working tree. Vì sandbox không chạy shell, một bước `agent()` rẻ (`explorer`) chạy trước, kiểm tra base resolve được và diff không rỗng, rồi ghim SHA của HEAD và merge-base cho reviewer và verifier. Nếu base sai hoặc diff rỗng, script trả `{ status: "no_review", base, reason }` và không gọi reviewer. `args.scope` ghi đè phạm vi và bỏ qua bước kiểm tra. Ba lượt chạy song song và báo riêng, không trộn: trục chất lượng (kết quả `findings`/`refuted`), trục Spec (`spec`, lấy từ `args.spec` hoặc issue/plan được nhắc trong commit; không có thì `{ status: "no spec" }` và không gọi agent) và adversarial (`adversarial`). Adversarial có scope gate: bỏ khi diff ≤2 tệp, ≤30 dòng và không đụng auth, deps, schema (bước kiểm tra trả số dòng, cờ nhạy cảm và tham chiếu spec); `args.adversarial` true/false ép chạy hoặc bỏ, và với `args.scope` tự cấp (không có thống kê diff) adversarial chỉ chạy khi `args.adversarial=true`. Workflow chuyển cả batch finding từ Medium trở lên của ba trục (ID spec có tiền tố `S-`, adversarial `A-`) sang verifier, rồi adjudicate tất định vào `adjudication`: Accept khi verifier xác nhận hoặc Critical/High chưa kiểm chứng được, Reject khi bị bác bỏ, Defer cho Low và Medium chưa kiểm chứng (Low nằm trong `deferred`). `code-reviewer` có references `smell-baseline.md`, `spec-compliance.md`, `adversarial-scope-gate.md`, `drift-checklist.md`; `test-writer` có `scenario-dimensions.md`, `test-anti-patterns.md`. `utracode:fix-bug` nhận `args.symptom` (bắt buộc), `args.scope`, `args.fixer` và `args.verifier` (chọn provider, hai bên phải khác nhau, trừ khi chỉ còn một provider bật). Script chạy 5 bước: dựng một lệnh đỏ tất định (`bug-fixer`), thu nhỏ repro và chụp baseline git, 3–5 giả thuyết kiểm song song bằng tối đa 4 `explorer` chỉ đọc, sửa bằng `bug-fixer` là writer duy nhất (regression RED→GREEN, thêm MUTATE→RED→RESTORE→GREEN cho auth, tiền, state machine, security; được commit, không push; tối đa 3 lần), rồi verify chéo bằng `verifier` khác provider. Không dựng được lệnh đỏ, bước baseline hỏng, bản sửa chạm boundary chưa có quyết định hoặc sửa thất bại 3 lần thì script trả `{ status: "needs_decision", questions }`; chạy tiếp bằng `resumeFromRunId` cùng `args` gốc và `args.decisions` (id câu hỏi `loop-*` đưa vào bước dựng loop, `fix-*` vào bước sửa), các bước chẩn đoán đã xong dùng cache. Kết quả cuối theo handoff 6 ô (`outcome`, `candidate`, `scope`, `verification`, `unknownRisk`, `ownership`). Các bước `agent()` của workflow nhận danh sách tệp references của agent (như `create_worker`) và đọc nội dung qua `read_agent_reference`; `bug-fixer` có `diagnosis-loop.md`, `hypotheses-instrument.md` và `hitl-loop.template.sh`.

Bốn script rủi ro thấp khác đều dùng `agent()`, `parallel()` và schema, trả handoff 6 ô và chỉ đọc trừ `implement-verify`:

- `utracode:security-audit` (`args.scope`, `args.base`, `args.scanner`, `args.verifier`): bước kiểm tra xác định stack và phạm vi (scope, rồi diff theo base, rồi toàn repo); bốn agent chỉ đọc chạy song song (STRIDE, OWASP, dependency, secret); gom, dedupe theo vị trí và class, xếp Critical/High/Medium/Low; secret chỉ hiện 4 ký tự đầu và 2 ký tự cuối (agent chỉ trả `first4`, `last2`, `length`; script còn quét lại mọi trường văn bản); finding Medium trở lên đi qua verifier khác provider (batch ≤8 để không vượt giới hạn IPC). Không sửa; mỗi finding Accept có `suggestedFix` trỏ tới `fix-bug`. Phạm vi rỗng trả `{ status: "no_audit" }`.
- `utracode:predict-change` (`args.proposal`, `args.files`, `args.analyst`): kiểm tra đề xuất trước (mơ hồ hoặc ≥3 persona không đánh giá được thì `needs_decision`, id `predict-*`); năm persona độc lập chạy batch 4 + 1 và không thấy kết quả của nhau; gom đồng thuận/xung đột; mỗi xung đột (tối đa 3) có một vòng debate giữa persona liên quan; verdict `GO`/`CAUTION`/`STOP` kèm rủi ro chính, script áp sàn tất định (blocker chưa giải quyết ⇒ STOP, rủi ro High hoặc persona phản đối ⇒ ít nhất CAUTION). Agent mặc định `planner`; references `predict-personas.md`.
- `utracode:plan-redteam` (`args.plan`, `args.reviewer`, `args.verifier`): 2–4 reviewer theo số phase (1–2 → 2, 3–5 → 3, ≥6 → 4; plan một tệp theo độ dài), mỗi người một góc nhìn; dedupe, tối đa 15 finding (phần cắt nằm ở `overflow`); finding High trở lên qua verifier khác provider; adjudicate Accept/Reject/Defer. Không sửa file plan; trả `proposedEdits`. References `redteam-personas.md` của `planner`.
- `utracode:implement-verify` (`args.task`, `args.acceptance`, `args.base`, `args.implementer`, `args.tester`, `args.reviewer`): tối đa 3 vòng, `implementer` là writer duy nhất (commit theo `writer-rules.md`, không push) → `verifier` chạy test và typecheck trả output thô và exit code (phải trên đúng SHA đã commit) → `code-reviewer` review dải `base..SHA` (chỉ khi test xanh). Dừng khi test xanh và không còn finding Critical/High; quá 3 vòng, writer bị chặn boundary hoặc base sai thì `needs_decision` (id `impl-*`). Tester và reviewer khác provider với implementer. Sàn proof là L2; reviewer báo phần nhạy cảm mà thiếu mutation thì vòng sau bắt buộc L3; repo có typecheck thì phải chạy. Run giới hạn 30 phút nên 3 vòng có thể hết giờ (run lỗi, không phải `needs_decision`): chạy tiếp bằng `resumeFromRunId`, commit đã tạo vẫn còn.
Với bốn script, ghi đè `args.<role>` mà hai bên cùng provider thì script báo lỗi trước khi gọi agent. `code-reviewer` có thêm `security-checklist.md`.

### Lưu run và dọn dẹp

Mỗi run được lưu bền trên máy chạy daemon tại `plugin-data/utracode/runs/<runId>/` dưới daemon home (`$PASEO_HOME`, mặc định `~/.paseo`), gồm `run.json` (trạng thái), `steps.jsonl` (từng bước `agent()` đã xong, dùng cho resume) và `result.json` (kết quả). Khi plugin hoặc daemon khởi động lại, run đang `running` được đánh dấu `interrupted` thay vì mất. Plugin dọn run cũ nhất trước, không bao giờ xoá run đang chạy, theo ba giới hạn: quá 7 ngày, quá 50 run, tổng dung lượng quá 200 MiB.

### Kết quả workflow

Tin `[UtraCode]` báo hoàn thành chứa bản xem trước ngắn của kết quả, đường dẫn tới `result.json` và dung lượng. Kết quả đầy đủ (tối đa 8 MiB) được lưu trong tệp, không bị cắt. Đọc phần còn lại bằng `read_workflow_result` với `runId`; công cụ trả từng đoạn tối đa 32 KiB kèm `nextOffset` để đọc tiếp (`null` khi hết). Chỉ đọc được run thuộc workspace hiện tại và đã `done`. Dùng công cụ này thay vì mở tệp trực tiếp để tránh hỏi quyền đọc ngoài workspace.

### Resume

Truyền `resumeFromRunId` vào `run_workflow` để chạy lại script (có thể đã sửa) và dùng lại các bước của run trước.

- Cache key của mỗi bước gồm prompt, `opts` yêu cầu (kể cả model dự phòng) và hash định nghĩa agent. Bước nào đổi prompt, opts hoặc `AGENT.md` thì chạy lại; các bước còn lại dùng kết quả cũ với 0 token. Kết quả báo số bước dùng cache và token tiết kiệm.
- Chỉ người tạo run hoặc tổ tiên của họ resume được, trong cùng workspace. Main resume được run do Worker của nó tạo.
- Nếu run cũ còn chạy, plugin tự hủy và chờ nó dừng hẳn rồi mới resume. Run cũ ghi trạng thái `aborted` với lỗi "Bị huỷ để resume bởi run <id>." và người tạo run cũ (nếu khác người resume) nhận tin báo. Nếu không xác nhận được run cũ đã dừng thì từ chối.
- Lỗi lưu run (tạo thư mục, dọn run cũ) trả về agent gọi `run_workflow` dưới dạng lỗi, không chỉ ghi log.
- Bước cache dùng 0 token nên `budget.spent()` thấp hơn lần chạy gốc. Script rẽ nhánh theo `budget.spent()` hoặc `budget.remaining()` có thể đi đường khác khi resume.
- Run mới có `runId` mới; run cũ giữ nguyên cho tới khi bị dọn.