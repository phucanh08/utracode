export const meta = {
  name: "Review và kiểm chứng diff",
  description: "Review diff rồi kiểm chứng các finding trong một batch bằng provider khác.",
  phases: [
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

const scope = args?.scope ?? "Diff hiện tại trong workspace, gồm cả staged và unstaged.";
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
