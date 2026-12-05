import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { parseCommandFiles } from "./command-file.mjs";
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

// Gói references/ của mọi agent (kể cả thư mục con) để runtime đọc bản đi kèm qua read_agent_reference.
// Cùng giới hạn với runtime: 128 KiB mỗi tệp, tối đa 100 tệp mỗi agent, sâu tối đa 3 cấp, bỏ qua liên kết tượng trưng.
const maxReferenceBytes = 128 * 1024;
const maxReferenceFiles = 100;
const maxReferenceDepth = 3;
async function readReferences(directory, prefix = "", depth = 1) {
  const files = {};
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = prefix + entry.name;
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
    if (entry.isDirectory() && depth < maxReferenceDepth) {
      Object.assign(files, await readReferences(url, path + "/", depth + 1));
    } else if (entry.isFile()) {
      if ((await stat(url)).size > maxReferenceBytes) throw new Error(`references/${path} vượt giới hạn 128 KiB.`);
      files[path] = await readFile(url, "utf8");
    }
  }
  if (Object.keys(files).length > maxReferenceFiles) throw new Error(`Tối đa ${maxReferenceFiles} tệp references mỗi agent.`);
  return files;
}

async function readAllReferences() {
  const entries = await readdir(agentsDirectory, { withFileTypes: true });
  const result = {};
  for (const { name } of entries.filter((entry) => entry.isDirectory() && entry.name !== "references").sort((a, b) => a.name.localeCompare(b.name))) {
    const files = await readReferences(new URL(`${name}/references/`, agentsDirectory));
    if (Object.keys(files).length) result[name] = files;
  }
  return result;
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
    new URL("../server/agent-references.generated.ts", import.meta.url),
    "// Sinh từ .utracode/agents/<id>/references bằng npm run sync:agents.\n\n" +
      `export const agentReferences: Record<string, Record<string, string>> = ${JSON.stringify(await readAllReferences(), null, 2)};\n`,
  ),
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

// Slash command đi kèm: .utracode/commands/*.md -> shared/commands.generated.ts (client import được).
const commandsDirectory = new URL("../.utracode/commands/", import.meta.url);
const commandFiles = (await readdir(commandsDirectory, { withFileTypes: true }))
  .filter((entry) => entry.isFile()).map(({ name }) => name).sort();
const bundledCommands = parseCommandFiles(await Promise.all(commandFiles.map(async (file) => ({
  file,
  source: await readFile(new URL(file, commandsDirectory), "utf8"),
}))));
await writeFile(
  new URL("../shared/commands.generated.ts", import.meta.url),
  "// Sinh từ .utracode/commands bằng npm run sync:agents.\n\n" +
    `export const bundledCommands: readonly {\n  name: string;\n  description: string;\n  argumentHint: string;\n  argumentDefault?: string;\n  title?: string;\n  template: string;\n}[] = ${JSON.stringify(bundledCommands, null, 2)};\n`,
);
