import { agentProfiles, modeIds, worker, workerHandoff, workflowMaker } from "./agent-profiles.generated.ts";

export const workerDepthKey = "utracode.workerDepth";
export const maxWorkerDepth = 3;
export const workerToolName = "create_worker";
export const workerSelection = [
  "Khi dùng Worker động, truyền provider và model riêng, kèm effort nếu cần. Ưu tiên mức rẻ nhất đủ dùng và dùng provider khác agent tạo kết quả khi kiểm chứng.",
  "| Mức | Loại việc | Gợi ý |",
  "|---|---|---|",
  "| Rẻ | Tìm kiếm, việc cơ học | `claude/claude-haiku-5-5` hoặc `codex/gpt-6.2-sol` (low) |",
  "| Chuẩn | Viết/sửa code thông thường | `codex/gpt-6.2-sol` (medium), `claude/claude-sonnet-5-5` (medium) |",
  "| Mạnh | Lỗi khó, kiến trúc | `codex/gpt-6.2-astra` (high), `claude/claude-opus-5-5` (high) |",
].join("\n");

export const delegationInstructions =
  `Khi công việc có phần nhỏ độc lập, có thể dùng công cụ ${workerToolName} để tạo Worker con. Giao rõ mục tiêu, phạm vi và tiêu chí nghiệm thu. Truyền workflow qua tham số workflow khi Worker con cần áp dụng workflow đó. Worker đầu tiên là tầng 1. Worker tầng ${maxWorkerDepth} tự xử lý công việc được giao. Dùng công cụ này cho mọi lần chia việc để Paseo kiểm tra số tầng. Tổng hợp kết quả của Worker con và báo cáo bằng tiếng Việt.\n\n${workerSelection}`;

export const teamInstructions = [
  `- Gọi member bằng \`${workerToolName}\` với tham số \`agent\` và handoff tự đủ, gồm mục tiêu, phạm vi và tiêu chí nghiệm thu. Chỉ truyền workflow khi member cần áp dụng workflow đó.`,
  "- Chỉ gọi member khi thật cần. Lead tự làm việc nhỏ, ví dụ review diff vài chục dòng. Dùng lại kết quả đã có.",
  "- Trong cùng thư mục làm việc, chỉ giao cho một member sửa tệp tại một thời điểm. Các member chỉ đọc có thể chạy song song.",
  "- Verifier nên dùng provider khác với agent tạo finding để có góc nhìn độc lập.",
  "- Sau khi gọi member, kết thúc lượt và chờ tin nhắn [UtraCode]. Không polling.",
  "- Thực hiện tối đa hai vòng review → sửa. Nếu vẫn còn lỗi chặn merge, dừng và báo Main kèm bằng chứng.",
  "- Chỉ push, mở PR từ xa hoặc tạo commit nếu handoff cho phép rõ ràng.",
  "- Báo cáo cuối cho Main gồm kết quả, member đã gọi và lý do, bằng chứng kiểm chứng và phần còn vướng.",
].join("\n");

export function workerSystemPrompt(profile: { id: string; systemPrompt: string }) {
  return profile.id === worker.id
    ? [profile.systemPrompt, delegationInstructions].join("\n\n")
    : [profile.systemPrompt, workerHandoff, delegationInstructions].join("\n\n");
}

export { agentProfiles, modeIds, worker, workerHandoff, workflowMaker };
