export const meta = {
  name: "Review và kiểm chứng diff",
  description: "Review diff bằng Claude rồi kiểm chứng các finding trong một batch bằng Codex.",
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
phase("Review diff");
const review = await agent(
  `Rà soát phạm vi sau và trả findings có ID duy nhất. Workflow sẽ giao batch cho verifier sau bước này.\n${scope}`,
  { agentType: "code-reviewer", label: "Review diff", phase: "Review diff", schema: findingsSchema },
);
if (!review) return null;

const batch = review.findings.filter(({ severity }) => severity !== "Low");
if (!batch.length) return { findings: [], refuted: 0 };

phase("Kiểm chứng finding");
const verification = await agent(
  `Thử bác bỏ từng finding trong batch dựa trên code và test. Giữ nguyên ID trong verdict.\nPhạm vi: ${scope}\n${JSON.stringify(batch)}`,
  { agentType: "verifier", label: "Kiểm chứng batch", phase: "Kiểm chứng finding", schema: verdictsSchema },
);
if (!verification) log("Verifier chưa trả được verdict theo schema.");
const findings = batch.map((finding) => {
  const matches = verification?.verdicts.filter(({ id }) => id === finding.id);
  const verdict = matches?.length === 1 ? matches[0] : null;
  return { ...finding, verdict: verdict?.verdict ?? "uncertain", verification: verdict?.evidence ?? null };
});
return {
  findings: findings.filter(({ verdict }) => verdict !== "refuted"),
  refuted: findings.filter(({ verdict }) => verdict === "refuted").length,
};
