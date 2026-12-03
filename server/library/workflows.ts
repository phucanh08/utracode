import { stringify } from "yaml";
import { z } from "zod";
import {
  librarySlug, maxIdLength, workflowDraft,
  type LibrarySource, type TeamMember, type WorkflowDetail, type WorkflowDraft, type WorkflowKind, type WorkflowSummary,
} from "../../shared/library.ts";
import { defaultWorkflows } from "../default-workflows.generated.ts";
import { bundledScripts } from "../workflow/assets.generated.ts";
import { prepareWorkflow } from "../workflow/source.ts";
import { frontmatterPattern, MissingFrontmatterError, parseFrontmatter } from "./agent-file.ts";
import { listContained, readContained, removeContained, writeContained } from "./files.ts";

type Layer = { source: LibrarySource; root: string; prefix: string[] };
// content giữ nguyên văn bản của tệp, gồm cả YAML metadata với workflow hướng dẫn.
export type Guide = { id: string; description: string; agent: string; team?: TeamMember[]; content: string };
type Entry = {
  id: string;
  kind: WorkflowKind;
  description: string;
  name?: string;
  agent?: string;
  team?: TeamMember[];
  content: string;
  error?: string;
};

const extensions: Record<WorkflowKind, string> = { guide: ".md", script: ".workflow.js" };
const guideMetadata = z.object({
  description: z.string().trim().min(1),
  agent: z.string().trim().min(1),
  team: z.array(z.object({
    agent: z.string().trim().min(1),
    role: z.string().trim().min(1),
    when: z.string().trim().min(1),
  })).optional(),
});

export function isWorkflowId(id: string) {
  return id.length <= maxIdLength && librarySlug.test(id);
}

export function parseGuideFile(id: string, content: string): Guide {
  const { metadata, body } = parseFrontmatter(content);
  if (!body.trim()) throw new Error("Workflow cần có nội dung hướng dẫn sau YAML metadata.");
  const result = guideMetadata.safeParse(metadata);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return { id, ...result.data, content };
}

export function guideBody(content: string) {
  return (content.match(frontmatterPattern)?.[2] ?? content).trim();
}

function serializeGuide({ description, agent, team, content }: Extract<WorkflowDraft, { kind: "guide" }>) {
  const metadata = stringify({ description, agent, ...(team.length ? { team } : {}) });
  return `---\n${metadata}---\n\n${content.trim()}\n`;
}

function parseEntry(kind: WorkflowKind, id: string, content: string): Entry {
  if (kind === "guide") return { kind, ...parseGuideFile(id, content) };
  const { name, description } = prepareWorkflow(content).meta;
  return { id, kind, name, description, content };
}

function key(kind: WorkflowKind, id: string) {
  return `${kind}:${id}`;
}

const bundled = new Map<string, Entry>([
  ...defaultWorkflows.map((guide): [string, Entry] => [key("guide", guide.id), { kind: "guide", ...guide }]),
  ...Object.entries(bundledScripts).map(([id, content]): [string, Entry] => [key("script", id), parseEntry("script", id, content)]),
]);

type AgentLookup = { resolve(id: string): Promise<unknown> };

export function createWorkflowLibrary(dataDir: string, agents: AgentLookup) {
  const custom: Layer = { source: "custom", root: dataDir, prefix: [] };
  const repoLayer = (cwd: string): Layer => ({ source: "repo", root: cwd, prefix: [".utracode"] });
  const segments = ({ prefix }: Layer, kind: WorkflowKind, id: string) => [...prefix, "workflows", id + extensions[kind]];

  async function read(layer: Layer, kind: WorkflowKind, id: string) {
    const content = await readContained(layer.root, segments(layer, kind, id));
    return content === undefined ? undefined : parseEntry(kind, id, content);
  }

  async function readLayer(layer: Layer) {
    const files = await listContained(layer.root, [...layer.prefix, "workflows"]);
    const loaded = new Map<string, Entry>();
    await Promise.all(files.map(async (file) => {
      if (!file.isFile()) return;
      // Kiểm tra đuôi script trước vì tên script cũng kết thúc bằng một đuôi tệp thông thường.
      const kind: WorkflowKind | undefined = file.name.endsWith(extensions.script) ? "script"
        : file.name.endsWith(extensions.guide) ? "guide" : undefined;
      if (!kind) return;
      const id = file.name.slice(0, -extensions[kind].length);
      if (!isWorkflowId(id)) return;
      try {
        const entry = await read(layer, kind, id);
        if (entry) loaded.set(key(kind, id), entry);
      } catch (error) {
        // Thư mục workflow của repo có thể chứa ghi chú Markdown không phải workflow.
        if (layer.source === "repo" && error instanceof MissingFrontmatterError) return;
        loaded.set(key(kind, id), { id, kind, description: "", content: "", error: (error as Error).message });
      }
    }));
    return loaded;
  }

  // Thứ tự ưu tiên: repo, bản tuỳ chỉnh trên host, bản đi kèm plugin.
  async function resolveWithOrigin(kind: WorkflowKind, id: string, cwd?: string) {
    if (!isWorkflowId(id)) return;
    const layers: LibrarySource[] = [];
    let winner: { source: LibrarySource; entry: Entry } | undefined;
    for (const layer of [...(cwd ? [repoLayer(cwd)] : []), custom]) {
      // Chỉ lớp đang có hiệu lực mới được báo lỗi. Lớp bị che khuất chỉ cần ghi nhận là có tồn tại.
      const entry = winner ? await read(layer, kind, id).catch(() => true) : await read(layer, kind, id);
      if (!entry) continue;
      layers.push(layer.source);
      if (entry !== true) winner ??= { source: layer.source, entry };
    }
    const fallback = bundled.get(key(kind, id));
    if (fallback) {
      layers.push("bundled");
      winner ??= { source: "bundled", entry: fallback };
    }
    return winner && { ...winner, layers };
  }

  // Các workflow dùng được trên host: bản tuỳ chỉnh hợp lệ thay cho bản đi kèm cùng ID.
  async function hostEntries(kind: WorkflowKind) {
    const entries = new Map([...bundled].filter(([, entry]) => entry.kind === kind));
    for (const [entryKey, entry] of await readLayer(custom)) {
      if (entry.kind === kind && !entry.error) entries.set(entryKey, entry);
    }
    return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  return {
    async list(cwd?: string): Promise<WorkflowSummary[]> {
      const merged = new Map<string, WorkflowSummary>();
      const add = (source: LibrarySource, entryKey: string, { content: _, team: __, ...entry }: Entry) => {
        merged.set(entryKey, { ...entry, source, layers: [source, ...(merged.get(entryKey)?.layers ?? [])] });
      };
      for (const [entryKey, entry] of bundled) add("bundled", entryKey, entry);
      for (const layer of [custom, ...(cwd ? [repoLayer(cwd)] : [])]) {
        for (const [entryKey, entry] of await readLayer(layer)) add(layer.source, entryKey, entry);
      }
      return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind));
    },

    async get(kind: WorkflowKind, id: string, cwd?: string): Promise<WorkflowDetail> {
      const found = await resolveWithOrigin(kind, id, cwd);
      if (!found) throw new Error(`Không có workflow với ID "${id}".`);
      const { entry, source, layers } = found;
      return {
        ...entry,
        team: entry.team ?? [],
        content: kind === "guide" ? guideBody(entry.content) : entry.content,
        source,
        layers,
      };
    },

    async save(input: WorkflowDraft, overwrite: boolean): Promise<WorkflowDetail> {
      const draft = workflowDraft.parse(input);
      let text = draft.content;
      if (draft.kind === "guide") {
        for (const id of new Set([draft.agent, ...draft.team.map(({ agent }) => agent)])) {
          if (id !== "worker" && !await agents.resolve(id)) throw new Error(`Agent "${id}" không tồn tại trên host.`);
        }
        text = serializeGuide(draft);
      }
      try {
        parseEntry(draft.kind, draft.id, text);
      } catch (error) {
        throw new Error(`Workflow không hợp lệ. ${(error as Error).message}`);
      }
      await writeContained(dataDir, segments(custom, draft.kind, draft.id), text, overwrite);
      return this.get(draft.kind, draft.id);
    },

    async remove(kind: WorkflowKind, id: string) {
      if (!isWorkflowId(id)) throw new Error("ID workflow không hợp lệ.");
      return removeContained(dataDir, segments(custom, kind, id));
    },

    // Tham chiếu utracode:<id>: bản tuỳ chỉnh trên host rồi tới bản đi kèm.
    async guide(id: string): Promise<Guide | undefined> {
      const entry = (await resolveWithOrigin("guide", id))?.entry;
      return entry?.agent === undefined ? undefined : { ...entry, agent: entry.agent };
    },

    // Đường dẫn tương đối của workflow hướng dẫn trong repo, nếu repo có tệp cùng ID.
    async repoGuidePath(cwd: string, id: string) {
      if (!isWorkflowId(id)) return;
      const layer = repoLayer(cwd);
      const path = segments(layer, "guide", id);
      return await readContained(layer.root, path) === undefined ? undefined : path.join("/");
    },

    async guides() {
      return (await hostEntries("guide")).flatMap((entry): Guide[] =>
        entry.agent === undefined ? [] : [{ ...entry, agent: entry.agent }]);
    },

    scripts() {
      return hostEntries("script");
    },

    // Mã nguồn script tuỳ chỉnh trên host, dùng khi nạp workflow cho run_workflow.
    async customScript(id: string) {
      return isWorkflowId(id) ? readContained(dataDir, segments(custom, "script", id)) : undefined;
    },
  };
}

export type WorkflowLibrary = ReturnType<typeof createWorkflowLibrary>;
