# Kiến trúc UtraCode

UtraCode điều phối nhiều agent theo vai trò cho Paseo. Plugin không cài profile agent lên host: agent do plugin định nghĩa được `create_worker` dùng trực tiếp.

- **Worker** là mẫu vai trò dùng khi tạo agent động qua `create_worker`. Worker tầng 1 và 2 có thể dùng `create_worker` để tạo Worker con trong cùng workspace. Worker tầng 3 trực tiếp xử lý phần việc. Số tầng lưu trong metadata của Worker và được kiểm tra khi dùng `create_worker`; agent Paseo thông thường không có metadata tầng. Hướng dẫn ủy quyền (và bảng chọn model) chỉ do hook mở phiên thêm vào prompt đúng một lần, theo tầng thật; system prompt của Worker và `worker/AGENT.md` không lặp lại, và Worker không có công cụ `create_worker` (tầng 3, hoặc `allowSubWorkers: false`) chỉ nhận câu "không tạo agent con".
- **WorkFlow Maker** ưu tiên thư mục workflow theo quy ước của kho mã, mặc định `.utracode/workflows/`. Khi repo chưa có workflow phù hợp, agent đọc bộ workflow đi kèm plugin và workflow tuỳ chỉnh trên host qua `read_workflow` và trả tham chiếu cho Main. Main dùng `create_workflow_maker` để khởi chạy agent này.

Quy trình: với mỗi task, Main gọi `create_workflow_maker` để tìm hoặc tạo workflow phù hợp. Workflow khai báo agent `lead` và `team` (roster member); lead nhận roster trong handoff và gọi member khi cần theo mô hình Main → lead → member → trợ lý của member. Main hoặc lead dùng `create_worker` để dựng Worker từ định nghĩa agent (repo, rồi bản tuỳ chỉnh trên host, rồi bản đi kèm). Agent tạo qua `create_worker` bắt đầu ở tầng 1. Plugin không gắn gì vào profile của host; phiên bản cũ từng cài profile, và tab **Agents** hiện nút **Gỡ profile UtraCode cũ khỏi host** khi còn phát hiện chúng.

Plugin yêu cầu Paseo 0.19.0 trở lên và hỗ trợ điều phối với Codex hoặc Claude.

Thuật ngữ: [glossary.md](glossary.md). Workflow, agent đi kèm và quy ước chung: [workflows.md](workflows.md). Lý do các quyết định: [decisions/README.md](decisions/README.md).

## Tuỳ chỉnh workflow và agent

Màn **Settings → Plugins → UtraCode** có bốn tab: **Workflows**, **Agents**, **Memory** ([Project memory](#project-memory)) và **Tự chạy tiếp** ([mục riêng](#tự-chạy-tiếp)). **Workflows** và **Agents** liệt kê, xem, tạo, sửa và xoá workflow và agent chuyên trách của plugin. Trên màn rộng, danh sách nằm cạnh form chi tiết; trên điện thoại hoặc cửa sổ hẹp, bấm một mục để mở form và dùng nút quay lại để về danh sách.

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

## Slash command

Slash command đi kèm định nghĩa bằng tệp `.utracode/commands/<name>.md` (cách viết: [CONTRIBUTING.md](../CONTRIBUTING.md#thêm-slash-command)); `scripts/sync-agents.mjs` kiểm tra (`scripts/command-file.mjs`) và sinh `shared/commands.generated.ts`, `index.client.tsx` đăng ký mọi lệnh trong đó. Chỉ có lớp đi kèm: chưa đọc lệnh từ repo đích hay host, và Settings chưa có tab Commands. Hiện có `/docs-init [ghi chú]`, `/docs-update [phạm vi hoặc ghi chú]` và `/docs-migrate [phạm vi hoặc ghi chú]`, giao Worker chạy `update-documentation` mode `init`/`update`/`migrate`; args rỗng thì `argumentDefault` thay cho `$ARGUMENTS` (`update` khớp docs với thay đổi gần đây so với nhánh đích, `init` quét cả repo, `migrate` đọc toàn bộ docs hiện có).

Văn bản lệnh không tới agent (Paseo `addSlashCommand`); `onSubmit` render prompt (`renderCommandPrompt`, `shared/commands.ts`) rồi gửi hoặc tạo agent (`runSlashCommand`). Phía server không tạo Worker, nên brief, review và báo cáo đi theo quy trình thường. Lỗi `send`/`create` làm Paseo hiện toast.

- **Đăng ký `context: "workspace"` một lần mỗi lệnh.** Paseo ẩn lệnh `agent` trong draft, còn lệnh `workspace` hiện ở cả draft lẫn chat có agent (nguồn Paseo: `plugins/client-slash-commands/index.ts`, bản 0.19.x).
- **Chat có agent** (tab `paseo/agent` đang focus trong `workspaceLayout.get()`): gửi prompt cho chính agent đó (Main). `PluginComposer` không có agent id nên phải đọc từ layout.
- **Chat mới (draft)**: tạo agent mới trong workspace hiện tại (model mới nhất của dòng `opus` trên Claude, `thinkingOptionId` `high` nếu model có; `claude` bị tắt trong Settings thì dòng `astra` trên Codex; title lấy từ `title` của lệnh, mặc định `/<name>`) với prompt đó, rồi mở tab. Agent mới không có metadata Worker nên hook `agent.open.before` (`tierLaunch`, `index.server.ts`) gán vai trò Main. API tạo agent của Paseo không hiểu tên dòng nên `agentSelection` (`shared/commands.ts`) đổi sang ID trước; không lấy được danh sách model hoặc host thiếu dòng thì báo lỗi, không tạo agent.
- **Giới hạn**: lệnh không chạy khi composer có đính kèm; cần Paseo ≥ 0.19.0 (`workspaceLayout`).

## Project memory

Mỗi project có một memory dùng chung cho mọi agent tương tác có workspace (Main, Worker, WorkFlow Maker), mọi provider; agent nền bị bỏ, gồm cả bước `agent()` của workflow script (runner tạo chúng với `background: true`). Vị trí: `.utracode/memory/` ở **root checkout** (`projectRootPath` của workspace), nên mọi worktree của project dùng chung một memory thay vì tách theo nhánh. Mã: `server/memory/`. Định dạng giống `.alp/memory` của Alp để chép qua lại được.

- **Tệp.** Topic là `*.md` phẳng, mở đầu bằng header YAML `name`, `description` (một dòng, bắt buộc) và `metadata` (tuỳ chọn). `MEMORY.md` gồm phần ghi chú tự do và khối mục lục giữa `<!-- utracode:topics … -->` và `<!-- /utracode:topics -->`. **Plugin tự sinh lại khối mục lục** sau mỗi lần ghi hoặc xoá topic, tuần tự theo thư mục trong tiến trình daemon, để Worker chạy song song không ghi đè mục lục của nhau; agent chỉ viết phần ghi chú, khối mục lục trong content bị bỏ ([ADR-0019](decisions/0019-project-memory.md)).
- **Vào prompt.** Hook mở phiên (`index.server.ts`, `agent.open.before`) thêm phần ghi chú (cắt ở 200 dòng / 25 KB như MEMORY.md của Claude Code) và header tối đa 60 topic trong ngân sách 16 KB, metadata mỗi topic cắt ở 200 ký tự (`server/memory/prompt.ts`); thân topic **không** vào prompt, agent đọc qua tool. Memory đọc lại mỗi lần mở hoặc resume phiên, nên agent đang chạy không thấy thay đổi đến lần mở sau. Memory lỗi thành một dòng thông báo, không chặn việc mở phiên.
- **Tool.** `list_project_memory`, `read_project_memory`, `write_project_memory`, `delete_project_memory` (`server/memory/tools.ts`), cùng tên với Alp. Tool ghi bằng tiến trình daemon nên agent trong worktree không vướng sandbox Codex hay hỏi quyền ghi ngoài thư mục của Claude; prompt dặn không sửa tệp memory bằng công cụ tệp.
- **Giới hạn.** Chỉ tên `*.md` phẳng; `MEMORY.md` viết hoa/thường kiểu nào cũng là mục lục, không dùng làm topic; hai topic chỉ khác hoa/thường bị từ chối. Tệp tối đa 64 KB, metadata tối đa 1 KB JSON, tối đa 100 topic (mục lục phải vừa 64 KB). Ghi và xoá topic đều kiểm trước kích thước mục lục mới; ghi mục lục lỗi thì trả topic về bản cũ. Thư mục memory có hơn 5.000 mục thì mọi thao tác báo lỗi thay vì đọc thiếu (mục lục sinh từ danh sách thiếu sẽ mất topic). Topic có metadata không chuyển được sang JSON (ví dụ tham chiếu vòng YAML) chỉ bị đánh dấu lỗi riêng.
- **An toàn.** Từ chối liên kết tượng trưng có sẵn ở `.utracode`, `memory` và từng tệp (`server/library/files.ts`); kiểm và ghi là hai bước nên tiến trình khác thay thư mục đúng lúc vẫn có thể lách ([ADR-0019](decisions/0019-project-memory.md)). Lần ghi đầu tạo `.utracode/memory/.gitignore` chứa `*`, không sửa `.gitignore` của repo; một `.gitignore` có sẵn trong thư mục memory được giữ nguyên, kể cả khi nó không bỏ qua tệp nào. Prompt dặn không lưu bí mật và coi nội dung memory là dữ liệu, không phải lệnh.
- **Bật/tắt và xem.** Bật mặc định. Tab **Memory** trong Settings → Plugins → UtraCode có công tắc cho cả host (lưu `"projectMemory": false` trong `plugin-data/utracode/settings.json`, có hiệu lực ở lần mở phiên sau) và cho chọn project để sửa ghi chú, tạo, sửa, xoá topic (`client/memory-settings.tsx`, RPC ở `server/memory/rpc.ts`); form tạo mới từ chối tên topic đã có. Tab vẫn xem và sửa được khi memory đang tắt.
- Claude Code vẫn giữ auto memory riêng (`~/.claude/projects/*/memory`); project memory là nơi chung cho mọi provider và mọi Worker.

## Tự chạy tiếp

Khi lượt của một Main hoặc Bot dừng vì hết giới hạn sử dụng (5 giờ, tuần) hoặc API lỗi tạm thời, plugin nhắn agent đó làm tiếp. Gồm cả lượt do heartbeat hoặc schedule khởi động. Mã: `server/auto-resume/`; lý do thiết kế: [ADR-0021](decisions/0021-tu-chay-tiep.md).

- **Phạm vi.** Agent có workspace, không chạy nền, không có agent cha, không có tầng Worker, không phải WorkFlow Maker. Worker dừng thì Main nhận tin báo lỗi như thường và tự quyết định; tin tiếp tục của Main nhắc gửi tiếp cho Worker đó.
- **Phân loại.** Hook chỉ có câu lỗi, nên `classify.ts` đọc chữ: *limit* (kèm giờ mở lại nếu câu có), *transient* (5xx, 408, 429 ngắn hạn, quá tải, mạng), còn lại không xử lý (xác thực, yêu cầu sai, hết tiền, lượt bị huỷ, prompt quá dài). Câu lạ rơi vào nhóm cuối. `isModelLimitError` (`server/worker-model.ts`) dùng chung phần nhận câu limit.
- **Giờ tiếp tục.**

  | Lý do | Lúc gửi |
  |---|---|
  | limit, biết giờ mở lại (từ câu lỗi, rồi từ cửa sổ chung đã cạn trong usage) | 1 phút sau giờ đó |
  | limit, không biết giờ | sau 30 phút, gấp đôi mỗi lần tới 24 giờ |
  | transient | sau 1, 3, 10, 30 phút, rồi mỗi giờ |

  Trước khi gửi vì limit, plugin đọc lại usage: cửa sổ 5 giờ hoặc tuần còn cạn thì chờ tiếp, không tính lần. Cửa sổ riêng của một model bị bỏ qua để không chặn agent dùng model khác.
- **Giới hạn số lần.** Dừng sau 12 lần liên tiếp không có tiến triển. Câu trả lời thật hoặc tool call trước khi lỗi đưa số đếm về 0; với lỗi API, lượt tiếp tục còn phải chạy được ít nhất 10 phút (`steadyTurn`, `server/auto-resume/index.ts`). Dòng `[System Error]`, heartbeat và tin của Worker không tính, dù hai loại sau hiện trong timeline dưới dạng tool call.
- **Hết chờ** khi: lượt tiếp tục hoặc một lượt người dùng nhắn hoàn thành, một lượt bị dừng, lượt lỗi vì lý do không xử lý, agent bị archive hoặc xoá, người dùng bấm **Bỏ chờ**, hoặc tắt công tắc. Heartbeat hay tin Worker chạy xong thì **không** hết chờ, vì lượt đó không làm phần việc dở.
- **Không gửi trùng.** Trạng thái ở `plugin-data/utracode/auto-resume.json`, lưu trước khi gửi. ID tin sinh từ bản ghi và số vòng, gửi bằng `activeTurnBehavior: "queue"`: daemon bỏ qua tin cùng ID **và cùng nội dung** đã nhận, nên `resumeText` không được chứa thứ thay đổi giữa hai lần gửi. Sau khi plugin reload, bản ghi đã gửi được đối chiếu với snapshot và timeline; lượt vẫn chạy trong daemon thì plugin đợi.
- **Đồng hồ.** Timer của Node đứng khi máy ngủ nên plugin đọc giờ tường ít nhất mỗi phút. `contribute()` không có `PaseoApi`: sau khi khởi động lại, hook hoặc RPC đầu tiên (thường là `bot.status` của dòng Bot trên sidebar) mới đánh thức việc gửi. Daemon chạy mà không có app kết nối và không có agent nào hoạt động thì bản ghi quá hạn phải đợi.
- **Schedule tạo agent mới.** Daemon archive agent và workspace ngay khi run lỗi, nên archive trong 5 phút sau lượt lỗi không bị coi là của người dùng. Thư mục còn thì plugin gửi vào chính agent đó (daemon tự bỏ archive) và archive lại khi xong. Worktree đã bị xoá thì plugin gọi `paseo schedule run-once` qua `PASEO_CLI`, chỉ khi schedule còn `active`. Mỗi schedule giữ một bản ghi: ưu tiên run đã làm dở, rồi run mới nhất.
- **Bật/tắt và xem.** Tab **Tự chạy tiếp** có công tắc cho cả host (bật mặc định, lưu `"autoResume": false` khi tắt, có hiệu lực ngay) và danh sách agent đang chờ. Bấm Stop khi agent không chạy lượt nào không bỏ chờ được, vì Paseo không báo việc đó cho plugin.

## Tạo Worker

Gọi `create_worker` với `title` và `task`; có thể thêm `workflow`, `agent`, `fork`, `allowSubWorkers` và `provider`, `model`, `effort`. `allowSubWorkers: false` (mặc định `true`, giữ hành vi cũ) làm harness không cấp công cụ `create_worker` cho Worker con và mọi con cháu (metadata `utracode.noSubWorkers`), và `execute` từ chối nếu vẫn bị gọi; đây là cơ chế chặn thật, không chỉ lời dặn trong brief. Vai trò chọn theo `agent`, rồi trường `agent` của workflow, và cung cấp hướng dẫn, mode, giới hạn công cụ và model mặc định. Mode `auto` ứng với `auto-review` trên Codex và `auto` trên Claude. Tiêu đề Worker động hiển thị model đã chọn. `workspaceId` chỉ dành cho [Bot](bot.md): tạo Worker ở workspace khác trên cùng host, đọc lớp repo (`.utracode/`) theo thư mục workspace đích; Main và Worker gọi kèm `workspaceId` khác workspace của mình bị từ chối, `fork` không dùng kèm.

### Provider, model và effort

Agent có thể đặt `provider`, `model` và `effort` mặc định trong `AGENT.md`; cả 11 agent đi kèm (trừ `worker`) đều có, ví dụ `explorer` dùng `claude/haiku` (low), `verifier` dùng `codex/sol` (medium), `code-reviewer` và `planner` dùng `claude/opus` (high).

- **`model` là tên dòng hoặc ID đầy đủ.** Tên dòng (`opus`, `sonnet`, `astra`, `sol`…, kể cả dạng `claude/opus`) chạy phiên bản cao nhất của dòng đó trên host; ID đầy đủ (vd. `gpt-6.2-astra`) là ghim, giữ nguyên. Không có danh sách dòng hay phiên bản trong mã: cả hai đọc từ ID host trả (`shared/models.ts`), nên bản mới tự được dùng sau khi hết cache. Model `isSelectable: false` và ID không có phiên bản (vd. `opus[1m]` lấy từ `settings.json`) không tham gia chọn bản mới nhất; cùng phiên bản thì lấy bản không có hậu tố `[1m]`. Host đổi dạng ID thì tên dòng báo "không hợp lệ" và phải sửa mẫu nhận dạng ở `shared/models.ts`.
- Kết quả, tiêu đề Worker, thông báo, lựa chọn lưu lại và so sánh `excludedModel` dùng ID đã đổi. Ngoại lệ: provider không dùng được thì plugin không hỏi danh sách model của nó, nên thông báo nêu mặc định bị thay bằng tên dòng.
- Tên dòng trỏ sang bản không còn effort mặc định thì chạy với effort của bản đó và báo; effort bên gọi truyền rõ mà sai vẫn là lỗi.
- Tham số của `create_worker` hoặc `agent()` thắng mặc định. Mặc định chỉ áp khi cùng provider với lựa chọn; ghi đè sang provider khác phải truyền cả `model` và `effort`.
- Worker động và agent không có mặc định cần `provider` và `model`; Worker động có thể bỏ `effort` nếu model hỗ trợ `medium`.
- Plugin tra danh sách model và effort trên host (cache 5 phút) và trả các lựa chọn hợp lệ khi thiếu hoặc sai.
- **Model mặc định không dùng được** (không tồn tại, provider không khả dụng, hết quota): plugin chọn model khác, ưu tiên cùng provider rồi provider còn lại (bản mới nhất cùng dòng với model `isDefault` của host, vì `isDefault` có thể là bản cũ; bản `[1m]` cùng phiên bản với model đang lỗi cũng tính là model đang lỗi), giữ effort nếu hợp lệ, và ghi thông báo vào kết quả. Model do bên gọi truyền rõ không bị thay: sai thì trả lỗi kèm lựa chọn hợp lệ. Trong `agent()` của script, bước bị rate limit/quota/quá tải chạy lại một lần với model dự phòng (tôn trọng giới hạn của run; bước verifier không chuyển sang provider của reviewer). Với Worker tạo qua `create_worker`, bị limit giữa chừng thì plugin chỉ báo Main kèm gợi ý model, không tự tạo lại.
- **Kiểm chứng chéo**: chọn provider khác bên tạo kết quả. Trong `review-verify`, reviewer mặc định chạy Claude và verifier mặc định chạy Codex. Nếu bên gọi không truyền rõ provider verifier mà provider mặc định hoặc dự phòng trùng provider reviewer thực tế, plugin chuyển verifier sang provider còn lại. Provider còn lại không khả dụng (vd. hết quota) thì verifier chạy cùng provider, vẫn khác model bên tạo kết quả khi còn lựa chọn, ghi log và thêm trường `verification` ("Kiểm chứng cùng provider ...") thay vì báo lỗi. Bên gọi truyền rõ provider verifier trùng reviewer thì báo lỗi, trừ khi chỉ còn một provider bật.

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
- Rủi ro: hội thoại được gửi nguyên văn tới provider của Worker con, nên sang provider khác thì thông tin nhạy cảm đã xuất hiện cũng bị gửi sang. Plugin che secret theo mẫu (`redactSecrets`, `server/fork-context.ts:42-44`) trên từng dòng trước khi cắt, nhưng không lọc nội dung nhạy cảm không có mẫu nhận diện.

Giới hạn redact của fork (`server/redact.ts`): nháy đơn theo quy tắc shell (không có escape), nên giá trị kiểu Python `'q\'tail-secret'` chỉ được che đến nháy đơn kế tiếp và phần đuôi `tail-secret` có thể lộ; nháy kép theo escape JSON được che hết. Che theo mẫu nên không bắt được secret không có tiền tố hay tên khoá nhận diện.

Mỗi tin `[UtraCode]` có `messageId` và được ghi vào metadata của agent nhận trước khi xếp hàng. Lead chỉ báo hoàn thành khi các member đã gửi kết quả, các run đã dừng và timeline xác nhận mọi tin đang chờ thuộc lượt đã kết thúc. Danh sách tin đang chờ được khôi phục sau khi reload plugin.

## Lưu run, kết quả và resume

API và giới hạn của script: [workflows.md](workflows.md#workflow-script).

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
