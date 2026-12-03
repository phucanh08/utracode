import { readdir, readFile, writeFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { parseAgentFile, parseWorkerFile } from "../server/library/agent-file.ts";

const agentsDirectory = new URL("../.utracode/agents/", import.meta.url);
const modeIds = {
  codex: { default: "auto", auto: "auto-review", bypass: "full-access" },
  claude: { default: "default", auto: "auto", bypass: "bypassPermissions" },
};
async function readProfile(id, template) {
  const relativePath = `${id}/AGENT.md`;
  const source = await readFile(new URL(relativePath, agentsDirectory), "utf8");
  try {
    const extraPrompt = id === "workflow-maker"
      ? "\n\nNội dung mẫu dự phòng để lưu tệp workflow mới vào kho mã:\n\n" + template.trim()
      : "";
    return parseAgentFile(id, source, extraPrompt);
  } catch (error) {
    throw new Error(`.utracode/agents/${relativePath}: ${error.message}`, { cause: error });
  }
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

async function readProfiles(template) {
  const entries = await readdir(agentsDirectory, { withFileTypes: true });
  const ids = entries.filter((entry) => entry.isDirectory() && !["references", "worker"].includes(entry.name))
    .map(({ name }) => name).sort();
  return Promise.all(ids.map((id) => readProfile(id, template)));
}

const [workerSource, template, defaultWorkflows] = await Promise.all([
  readFile(new URL("worker/AGENT.md", agentsDirectory), "utf8"),
  readFile(new URL("workflow-maker/references/workflow-template.md", agentsDirectory), "utf8"),
  readDefaultWorkflows(),
]);
const { profile: worker, body: workerBody } = parseWorkerFile(workerSource);
const definitions = await readProfiles(template);
const profiles = new Map(definitions.map((profile) => [profile.id, profile]));
profiles.set(worker.id, worker);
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

if (!profiles.has("workflow-maker")) throw new Error("Cần có định nghĩa agent workflow-maker.");
const workerHandoff = workerBody.split("\n## Bàn giao cho Main\n")[1]?.trim();
if (!workerHandoff) throw new Error("Worker cần có mục Bàn giao cho Main.");

const output = [
  "// Sinh từ .utracode/agents bằng npm run sync:agents.",
  `export const modeIds = ${JSON.stringify(modeIds, null, 2)} as const;`,
  `export const worker = ${JSON.stringify(worker, null, 2)};`,
  `export const agentProfiles = ${JSON.stringify(Object.fromEntries([...profiles].filter(([id]) => id !== worker.id)), null, 2)} as const;`,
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
