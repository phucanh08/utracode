import { agentProfiles, modeIds, worker, workerHandoff, workflowMaker } from "./agent-profiles.generated.ts";

export const workerDepthKey = "utracode.workerDepth";
export const noSubWorkersKey = "utracode.noSubWorkers";
export const maxWorkerDepth = 3;
export const workerToolName = "create_worker";
export const workerSelection = [
  "Áp dụng bảng dưới đây cho mọi lần gọi agent, gồm Worker động, agent chuyên trách, WorkFlow Maker và bước agent() trong workflow script. Chọn theo độ khó, rủi ro và chi phí thực tế. Ưu tiên mức rẻ nhất đủ dùng và chọn provider khác agent tạo kết quả khi kiểm chứng.",
  "Agent có provider, model và effort mặc định trong AGENT.md thì không cần truyền lại; chỉ truyền khi người dùng yêu cầu model cụ thể hoặc bạn tự chọn khác mặc định. Agent không có mặc định, và Worker động, cần truyền provider, model và effort riêng. Dùng list_models để xem lựa chọn hợp lệ trên host.",
  "model ghi tên dòng (opus, sonnet, haiku, astra, sol…) thì chạy bản mới nhất của dòng đó trên host; chỉ ghi ID đầy đủ có phiên bản khi người dùng chỉ định đúng phiên bản đó. Quy tắc này áp dụng cho create_worker, create_workflow_maker, agent() trong script, AGENT.md và workflow mới. Công cụ create_agent của Paseo không hiểu tên dòng: với nó dùng ID mới nhất lấy từ list_models.",
  "Kiểm chứng chéo: khi bên tạo kết quả dùng cùng provider với mặc định của verifier, ghi đè provider (kèm model và effort) của verifier. Với utracode:review-verify, đặt lựa chọn cho từng bước trong args.reviewer và args.verifier.",
  "Run workflow bị dừng hoặc cần sửa một bước: chạy lại bằng run_workflow với resumeFromRunId, các bước chưa đổi dùng cache. Kết quả workflow dài chỉ hiện bản xem trước; đọc phần còn lại bằng read_workflow_result theo runId và nextOffset. Dùng fork=true ở create_worker khi Worker con cần hội thoại gần nhất của bạn; fork mặc định cùng provider, chỉ sang provider khác khi bạn truyền rõ, và không kèm agent hay workflow.",
  "| Mức | Loại việc | Gợi ý |",
  "|---|---|---|",
  "| Rẻ | Tìm kiếm, việc cơ học | `claude/haiku` hoặc `codex/sol` (low) |",
  "| Chuẩn | Viết/sửa code thông thường | `codex/sol` (medium), `claude/sonnet` (medium) |",
  "| Mạnh | Lỗi khó, kiến trúc | `codex/astra` (high), `claude/opus` (high) |",
].join("\n");

export const readAgentReferenceToolName = "read_agent_reference";

// Chỉ liệt kê tên tệp. Nội dung được đọc khi cần qua công cụ, không nhúng vào prompt.
export function withReferenceList(systemPrompt: string, agentId: string, files: readonly string[]) {
  if (!files.length) return systemPrompt;
  return [
    systemPrompt,
    `## Tài liệu tham khảo của agent\n\nAgent này có các tệp tham khảo dưới đây, chưa nạp sẵn. Khi cần, gọi \`${readAgentReferenceToolName}\` với \`agent\` là \`${agentId}\` và \`path\` là tên tệp. Bỏ \`path\` để liệt kê lại.\n${files.map((file) => `- ${file}`).join("\n")}`,
  ].join("\n\n");
}

export const delegationInstructions =
  `Khi công việc có phần nhỏ độc lập, có thể dùng công cụ ${workerToolName} để tạo Worker con. Giao rõ mục tiêu, phạm vi và tiêu chí nghiệm thu. Truyền workflow qua tham số workflow khi Worker con cần áp dụng workflow đó. Worker đầu tiên là tầng 1. Worker tầng ${maxWorkerDepth} tự xử lý công việc được giao. Dùng công cụ này cho mọi lần chia việc để Paseo kiểm tra số tầng. Tổng hợp kết quả của Worker con và báo cáo bằng tiếng Việt.\n\n${workerSelection}`;

export const teamInstructions = [
  `- Gọi member bằng \`${workerToolName}\` với tham số \`agent\` và handoff tự đủ, gồm mục tiêu, phạm vi và tiêu chí nghiệm thu. Chỉ truyền workflow khi member cần áp dụng workflow đó.`,
  "- Chỉ gọi member khi thật cần. Lead tự làm việc nhỏ, ví dụ review diff vài chục dòng. Dùng lại kết quả đã có.",
  "- Trong cùng thư mục làm việc, chỉ giao cho một member sửa tệp tại một thời điểm. Các member chỉ đọc có thể chạy song song.",
  "- Verifier nên dùng provider khác với agent tạo finding để có góc nhìn độc lập.",
  "- Sau khi gọi member, kết thúc lượt và chờ tin nhắn [UtraCode]. Không polling.",
  "- Thực hiện tối đa ba vòng review → sửa. Nếu vẫn còn lỗi chặn merge, dừng và báo Main kèm bằng chứng.",
  "- Được commit trong phạm vi sở hữu và phải commit trước khi gọi code-reviewer. Chỉ push hoặc mở PR từ xa nếu handoff cho phép rõ ràng.",
  "- Báo cáo cuối cho Main gồm kết quả, member đã gọi và lý do, bằng chứng kiểm chứng và phần còn vướng.",
].join("\n");

// Nằm sau đoạn bàn giao (không nằm trong workerHandoff) để hook nhận diện profile cũ vẫn khớp tiền tố.
export const decisionInstructions = `Khi buộc phải có quyết định của người dùng mà không tự chọn được mặc định hợp lý (làm thay đổi phạm vi, hành vi hoặc rủi ro), dừng việc phụ thuộc vào quyết định đó và kết thúc lượt bằng khối sau, mỗi câu một dòng. Main sẽ hỏi người dùng và chuyển câu trả lời cho bạn bằng send_agent_prompt:

[CẦN QUYẾT ĐỊNH]
1. <câu hỏi> — lựa chọn: A) ... B) ... (khuyến nghị: A, vì ...)

Chỉ dùng khi cần thiết; điều tự chọn được thì ghi trong báo cáo thay vì hỏi, mỗi mặc định Worker tự chọn ghi kèm nhãn.

Premise trong brief tách ràng buộc có nguồn khỏi lựa chọn đang dùng. Bạn được chất vấn lựa chọn đang dùng bằng bằng chứng; nếu đổi làm thay đổi phạm vi hoặc hành vi thì dùng [CẦN QUYẾT ĐỊNH]. Ràng buộc có nguồn thì không chất vấn.`;

// Hướng dẫn ủy quyền KHÔNG nằm trong system prompt: chỉ hook agent.open.before thêm đúng một lần,
// theo tầng thật và theo việc agent có công cụ create_worker hay không (tránh trùng và mâu thuẫn ở tầng cuối).
export function workerSystemPrompt(profile: { id: string; systemPrompt: string }) {
  return profile.id === worker.id
    ? [profile.systemPrompt, decisionInstructions].join("\n\n")
    : [profile.systemPrompt, workerHandoff, decisionInstructions].join("\n\n");
}

// Lời nhắc theo tầng, khớp với công cụ harness thực sự cấp (có create_worker khi canDelegate).
export function workerTierInstructions(depth: number, canDelegate: boolean) {
  if (canDelegate) return `Bạn là Worker tầng ${depth}. ${delegationInstructions}`;
  return `Bạn là Worker tầng ${depth}. Hãy trực tiếp thực hiện phần việc được giao, không tạo agent con.`;
}

// Công cụ built-in của Claude Code (gồm tên cũ), theo tài liệu công cụ của Claude Code / Claude Agent SDK.
// Không gồm MCP tool (mcp__*), nên phép trừ không bao giờ chặn công cụ MCP hay plugin.
// Nguồn: quan sát từ smoke test Paseo 2026-12-03 (Workflow, ReportFindings, ListAgents, ScheduleWakeup... còn lọt khi không có trong danh sách).
// Built-in mới của Claude Code cần bổ sung vào hằng này, vì Claude chặn bằng danh sách cố định.
export const claudeBuiltInTools = [
  "Agent", "Task", "AskUserQuestion", "Bash", "Edit", "Glob", "Grep", "Read", "Write", "NotebookEdit",
  "WebFetch", "WebSearch", "Skill", "ToolSearch", "TaskCreate", "TaskUpdate", "TaskStop", "KillShell",
  "KillBash", "Monitor", "TodoWrite", "ExitPlanMode",
  "Workflow", "ScheduleWakeup", "ListAgents", "ReportFindings", "SendMessage", "CronCreate", "CronDelete",
  "CronList", "RemoteTrigger", "EnterWorktree", "ExitWorktree", "EnterPlanMode", "PushNotification",
  "TaskGet", "TaskList", "TaskOutput", "LSP", "NotebookRead",
] as const;

// ToolSearch chỉ nạp schema của công cụ deferred (MCP của Paseo như create_worker, read_workflow, read_workflow_result);
// quyền dùng thật vẫn theo từng công cụ. Nên với allowlist, plugin không đưa nó vào disallowedTools
// (trừ khi người dùng tự cấm tường minh), nếu không agent có allowlist sẽ không gọi được công cụ MCP trên Claude.
const alwaysAllowedTools = new Set(["toolsearch"]);

export type ToolScope = { tools?: readonly string[]; disallowedTools?: readonly string[] };

// Claude: Paseo 0.18.2 validate providerOptions chặt và TỪ CHỐI khoá `tools`
// (lỗi: `Invalid providerOptions for 'claude': providerOptions: Unrecognized key: "tools"`), nên KHÔNG bao giờ gửi `tools`.
// Chỉ gửi disallowedTools = (built-in − tools − ToolSearch) ∪ disallowedTools; MCP tool không bị ảnh hưởng.
// Codex không có cơ chế tương đương: chỉ có câu nhắc trong prompt (xem withToolRestrictions).
export function roleOptions(provider: string, { tools, disallowedTools }: ToolScope = {}) {
  if (provider !== "claude") return undefined;
  if (!tools?.length) return disallowedTools?.length ? { disallowedTools: [...disallowedTools] } : undefined;
  const allowed = new Set(tools.map((tool) => tool.toLowerCase()));
  const blocked = new Set([
    ...claudeBuiltInTools.filter((tool) => !allowed.has(tool.toLowerCase()) && !alwaysAllowedTools.has(tool.toLowerCase())),
    ...(disallowedTools ?? []),
  ]);
  return { disallowedTools: [...blocked] };
}

// Câu nhắc về công cụ được ghép lúc launch, không lưu trong định nghĩa agent.
// `tools` có câu nhắc cho cả hai provider; `disallowedTools` chỉ cần câu nhắc với provider không chặn được (codex).
export function withToolRestrictions(
  systemPrompt: string,
  scope?: readonly string[] | (ToolScope & { provider?: string; agentId?: string }),
) {
  const { tools, disallowedTools, provider, agentId } = Array.isArray(scope) || !scope
    ? { disallowedTools: scope as readonly string[] | undefined } as ToolScope & { provider?: string; agentId?: string }
    : scope as ToolScope & { provider?: string; agentId?: string };
  let prompt = systemPrompt;
  if (tools?.length) {
    const prefix = agentId === workflowMaker.id ? "Chỉ" : "Khi thao tác với kho mã, chỉ";
    prompt += `\n\n## Giới hạn công cụ\n\n- ${prefix} dùng công cụ tương ứng với: ${tools.join(", ")}.`;
  }
  if (provider !== "claude" && disallowedTools?.length) {
    prompt += `\n\nKhông dùng các công cụ tương đương với: ${disallowedTools.join(", ")}.`;
  }
  return prompt;
}

export { agentProfiles, modeIds, worker, workerHandoff, workflowMaker };
