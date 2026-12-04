export const meta = {
  name: "Review và kiểm chứng diff",
  description: "Review các commit của nhánh so với base (mặc định main) rồi kiểm chứng finding trong một batch bằng provider khác.",
  phases: [
    { title: "Kiểm tra phạm vi", detail: "Chỉ chạy khi không truyền args.scope" },
    { title: "Review diff" },
    { title: "Kiểm chứng finding" },
  ],
};

const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
const findingsSchema = object({
  findings: {
    type: "array",
    items: object({
      id: string,
      severity: { type: "string", enum: ["Critical", "High", "Medium", "Low"] },
      location: string,
      issue: string,
      evidence: string,
    }),
  },
});
const verdictsSchema = object({
  verdicts: {
    type: "array",
    items: object({
      id: string,
      verdict: { type: "string", enum: ["confirmed", "refuted", "uncertain"] },
      evidence: string,
    }),
  },
});

const scopeSchema = object({
  ok: { type: "boolean" },
  base: string,
  mergeBase: string,
  head: string,
  commits: { type: "array", items: string },
  files: { type: "array", items: string },
  reason: string,
});
const reviewer = args?.reviewer;
const verifier = args?.verifier;
const explicitProvider = (selection) => {
  const model = typeof selection?.model === "string" ? selection.model.trim() : "";
  return selection?.provider ?? model.match(/^(codex|claude)\/.+$/)?.[1];
};
const reviewerProvider = explicitProvider(reviewer);
if (reviewerProvider && reviewerProvider === explicitProvider(verifier)) {
  throw new Error("Chọn provider khác reviewer cho verifier.");
}

// Mặc định review theo commit: git diff --merge-base <base> + git log <base>..HEAD, không đọc working tree.
// Sandbox không chạy shell, nên một agent rẻ kiểm tra base, diff rỗng và ghim SHA trước khi gọi reviewer.
let scope = args?.scope;
if (scope === undefined) {
  const base = args?.base ?? "main";
  if (typeof base !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._\/@^~-]*$/.test(base) || base.includes("..")) {
    throw new Error("args.base phải là tên nhánh, tag hoặc SHA hợp lệ.");
  }
  phase("Kiểm tra phạm vi");
  const check = await agent(
    `Chỉ đọc, không sửa tệp. Kiểm tra phạm vi review theo commit so với base "${base}" bằng git:\n` +
    `1. git rev-parse --verify "${base}^{commit}" — không resolve được thì ok=false, nêu lý do.\n` +
    `2. git merge-base "${base}" HEAD — không có thì ok=false.\n` +
    `3. git diff --merge-base "${base}" --name-only và git log --oneline "${base}..HEAD". Diff rỗng (không có tệp đổi) thì ok=false, reason nói rõ không có gì để review.\n` +
    `Bỏ qua working tree và thay đổi chưa commit. Trả ok, base (đúng "${base}"), mergeBase (SHA đầy đủ), head (SHA đầy đủ của HEAD), commits (mỗi phần tử "<sha ngắn> <tiêu đề>", cũ → mới), files (đường dẫn tệp đổi) và reason (rỗng khi ok=true).`,
    { agentType: "explorer", label: "Kiểm tra phạm vi", phase: "Kiểm tra phạm vi", schema: scopeSchema },
  );
  if (!check) return { status: "no_review", base, reason: "Không kiểm tra được phạm vi commit (bước kiểm tra lỗi hoặc không trả đúng schema)." };
  if (!check.ok || !check.commits.length || !check.files.length) {
    return { status: "no_review", base, reason: check.reason || "Diff rỗng: không có commit hoặc tệp nào để review." };
  }
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(check.head) || !sha.test(check.mergeBase)) {
    return { status: "no_review", base, reason: "Bước kiểm tra không trả SHA đầy đủ hợp lệ cho HEAD hoặc merge-base." };
  }
  scope = `Review theo commit, không đọc working tree và thay đổi chưa commit. HEAD đã ghim: ${check.head}; merge-base với ${base}: ${check.mergeBase}.\n` +
    `Xem diff bằng: git diff --merge-base ${base} ${check.head}. Xem tệp tại commit bằng: git show ${check.head}:<đường dẫn>.\n` +
    `Commit (${base}..${check.head}):\n${check.commits.map((commit) => `- ${commit}`).join("\n")}\n` +
    `Tệp đổi:\n${check.files.map((file) => `- ${file}`).join("\n")}`;
}

phase("Review diff");
const reviewResult = await agent(
  `Rà soát phạm vi sau và trả findings có ID duy nhất. Workflow sẽ giao batch cho verifier sau bước này.\n${scope}`,
  { provider: reviewer?.provider, model: reviewer?.model, effort: reviewer?.effort,
    agentType: "code-reviewer", label: "Review diff", phase: "Review diff", schema: findingsSchema, includeProvider: true },
);
if (!reviewResult) return null;
const { provider: actualReviewerProvider, value: review } = reviewResult;

const batch = review.findings.filter(({ severity }) => severity !== "Low");
if (!batch.length) return { findings: [], refuted: 0 };

phase("Kiểm chứng finding");
const verificationResult = await agent(
  `Thử bác bỏ từng finding trong batch dựa trên code và test. Giữ nguyên ID trong verdict.\nPhạm vi: ${scope}\n${JSON.stringify(batch)}`,
  { provider: verifier?.provider, model: verifier?.model, effort: verifier?.effort,
    agentType: "verifier", label: "Kiểm chứng batch", phase: "Kiểm chứng finding", schema: verdictsSchema,
    excludedProvider: actualReviewerProvider, includeProvider: true },
);
const verification = verificationResult?.value;
// Verifier chỉ chạy cùng provider với reviewer khi bên gọi không chọn rõ provider và provider còn lại không khả dụng.
const sameProvider = verificationResult && verificationResult.provider === actualReviewerProvider;
if (sameProvider) log(`Kiểm chứng cùng provider (${actualReviewerProvider}): provider khác không khả dụng, nên độ độc lập thấp hơn.`);
if (!verification) log("Verifier chưa trả được verdict theo schema.");
const findings = batch.map((finding) => {
  const matches = verification?.verdicts.filter(({ id }) => id === finding.id);
  const verdict = matches?.length === 1 ? matches[0] : null;
  return { ...finding, verdict: verdict?.verdict ?? "uncertain", verification: verdict?.evidence ?? null };
});
return {
  findings: findings.filter(({ verdict }) => verdict !== "refuted"),
  refuted: findings.filter(({ verdict }) => verdict === "refuted").length,
  ...(sameProvider ? { verification: `Kiểm chứng cùng provider (${actualReviewerProvider}): provider khác không khả dụng.` } : {}),
};
