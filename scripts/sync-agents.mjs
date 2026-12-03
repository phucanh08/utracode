import { readdir, readFile, writeFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";

const agentsDirectory = new URL("../.utracode/agents/", import.meta.url);
const modeIds = {
  codex: { default: "auto", auto: "auto-review", bypass: "full-access" },
  claude: { default: "default", auto: "auto", bypass: "bypassPermissions" },
};
const toolName = z.string().trim().min(1);
const toolList = z.union([
  z.array(toolName),
  z.string().transform((value) => value.split(",")).pipe(z.array(toolName)),
]).optional();
const workerMetadata = z.strictObject({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Phải là slug viết thường."),
  displayName: z.string().trim().min(1).optional(),
  description: z.string().min(1),
  tools: toolList,
  disallowedTools: toolList,
});
const profileMetadata = workerMetadata.extend({
  provider: z.enum(["codex", "claude"], "Provider phải là codex hoặc claude."),
  model: z.string().min(1),
  effort: z.string().trim().min(1),
  mode: z.enum(["bypass", "default", "auto"], "Mode phải là bypass, default hoặc auto."),
});

async function readProfile(id) {
  const relativePath = `${id}/AGENT.md`;
  const source = await readFile(new URL(relativePath, agentsDirectory), "utf8");
  const parts = source.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  if (!parts?.[2].trim()) {
    throw new Error(`.utracode/agents/${relativePath} cần có YAML metadata và nội dung hướng dẫn.`);
  }
  const metadata = parse(parts[1]);
  const result = (id === "worker" ? workerMetadata : profileMetadata).safeParse(metadata);
  if (!result.success) {
    const details = result.error.issues.map(({ path, message }) => {
      const field = path[0];
      if (field && !Object.hasOwn(metadata ?? {}, field)) return `${field}: thiếu khóa bắt buộc`;
      return path.length ? `${path.join(".")}: ${message}` : message;
    });
    throw new Error(`.utracode/agents/${relativePath}: ${details.join("; ")}`);
  }

  const { name, displayName, description, provider, model, effort, mode, tools, disallowedTools } = result.data;
  const options = provider === "claude" && disallowedTools?.length ? { disallowedTools } : undefined;
  const toolScope = id === "worker" || id === "workflow-maker" ? "Chỉ" : "Khi thao tác với kho mã, chỉ";
  const toolInstructions = [
    ...(tools?.length ? [`- ${toolScope} dùng công cụ tương ứng với: ${tools.join(", ")}.`] : []),
    ...(!options && disallowedTools?.length ? [`- Không dùng công cụ tương ứng với: ${disallowedTools.join(", ")}.`] : []),
  ];
  return {
    profile: {
      id,
      name: displayName ?? name,
      ...(id === "worker" ? {} : {
        provider,
        model,
        thinkingOptionId: effort,
        modeId: modeIds[provider][mode],
        options,
      }),
      notes: description,
      systemPrompt: parts[2].trim(),
    },
    toolInstructions,
  };
}

async function readDefaultWorkflows() {
  const directory = new URL("../.utracode/workflows/", import.meta.url);
  const files = await readdir(directory, { withFileTypes: true });
  const names = files
    .filter((file) => file.isFile() && /^[a-z]+(?:-[a-z]+)*\.md$/.test(file.name))
    .map(({ name }) => name)
    .sort();
  return Promise.all(names.map(async (name) => {
    const content = await readFile(new URL(name, directory), "utf8");
    const frontmatter = content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    const metadata = z.object({
      description: z.string().min(1),
      agent: z.string().min(1),
      team: z.array(z.object({
        agent: z.string().trim().min(1),
        role: z.string().trim().min(1),
        when: z.string().trim().min(1),
      })).optional(),
    })
      .safeParse(frontmatter && parse(frontmatter[1]));
    if (!metadata.success) {
      throw new Error(`.utracode/workflows/${name}: ${z.prettifyError(metadata.error)}`);
    }
    return { id: name.slice(0, -3), ...metadata.data, content };
  }));
}

async function readProfiles() {
  const entries = await readdir(agentsDirectory, { withFileTypes: true });
  const ids = entries.filter((entry) => entry.isDirectory() && entry.name !== "references")
    .map(({ name }) => name).sort();
  return Promise.all(ids.map(readProfile));
}

const [definitions, template, defaultWorkflows] = await Promise.all([
  readProfiles(),
  readFile(new URL("workflow-maker/references/workflow-template.md", agentsDirectory), "utf8"),
  readDefaultWorkflows(),
]);

const profiles = new Map(definitions.map(({ profile }) => [profile.id, profile]));
for (const { id, agent, team } of defaultWorkflows) {
  if (!profiles.has(agent)) {
    throw new Error(`.utracode/workflows/${id}.md: agent "${agent}" không tồn tại.`);
  }
  for (const [index, member] of (team ?? []).entries()) {
    if (!profiles.has(member.agent)) {
      throw new Error(`.utracode/workflows/${id}.md: team[${index}].agent "${member.agent}" không tồn tại.`);
    }
  }
}

const worker = profiles.get("worker");
const workflowMaker = profiles.get("workflow-maker");
if (!worker || !workflowMaker) {
  throw new Error("Cần có định nghĩa agent worker và workflow-maker.");
}
const workerHandoff = worker.systemPrompt.split("\n## Bàn giao cho Main\n")[1]?.trim();
if (!workerHandoff) throw new Error("Worker cần có mục Bàn giao cho Main.");
workflowMaker.systemPrompt +=
  "\n\nNội dung mẫu dự phòng để lưu tệp workflow mới vào kho mã:\n\n" + template.trim();

for (const { profile, toolInstructions } of definitions) {
  if (toolInstructions.length) {
    profile.systemPrompt += "\n\n## Giới hạn công cụ\n\n" + toolInstructions.join("\n");
  }
}

const output = [
  "// Sinh từ .utracode/agents bằng npm run sync:agents.",
  `export const modeIds = ${JSON.stringify(modeIds, null, 2)} as const;`,
  `export const worker = ${JSON.stringify(worker, null, 2)};`,
  `export const agentProfiles = ${JSON.stringify(Object.fromEntries([...profiles].filter(([id]) => id !== worker.id)), null, 2)};`,
  "export const { \"workflow-maker\": workflowMaker } = agentProfiles;",
  `export const workerHandoff = ${JSON.stringify(workerHandoff)};`,
].join("\n\n") + "\n";

const generatedFile = new URL("../shared/agent-profiles.generated.ts", import.meta.url);
await Promise.all([
  writeFile(generatedFile, output),
  writeFile(
    new URL("../server/default-workflows.generated.ts", import.meta.url),
    "// Sinh từ .utracode/workflows bằng npm run sync:agents.\n\n" +
      `export const defaultWorkflows = ${JSON.stringify(defaultWorkflows, null, 2)};\n`,
  ),
]);

const scriptsDirectory = new URL("../.utracode/workflows/", import.meta.url);
const workflowSuffix = ".workflow.js";
const scripts = (await readdir(scriptsDirectory, { withFileTypes: true }))
  .filter((entry) => entry.isFile() && /^[a-z0-9]+(?:-[a-z0-9]+)*\.workflow\.js$/.test(entry.name))
  .map(({ name }) => name).sort();
const bundledScripts = Object.fromEntries(await Promise.all(scripts.map(async (name) => [
  name.slice(0, -workflowSuffix.length),
  await readFile(new URL(name, scriptsDirectory), "utf8"),
])));
const sandboxChildSource = await readFile(new URL("../server/workflow/sandbox-child.cjs", import.meta.url), "utf8");
await writeFile(
  new URL("../server/workflow/assets.generated.ts", import.meta.url),
  "// Sinh bằng npm run sync:agents.\n\n" +
    `export const bundledScripts = ${JSON.stringify(bundledScripts, null, 2)};\n\n` +
    `export const sandboxChildSource = ${JSON.stringify(sandboxChildSource)};\n`,
);
