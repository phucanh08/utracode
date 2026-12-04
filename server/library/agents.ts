import { agentReferences } from "../agent-references.generated.ts";
import { agentProfiles } from "../../shared/agent-profiles.generated.ts";
import {
  agentDefinition, librarySlug, maxIdLength, reservedAgentIds,
  type AgentDefinition, type AgentDetail, type AgentSummary, type LibrarySource,
} from "../../shared/library.ts";
import { parseAgentFile, serializeAgentFile } from "./agent-file.ts";
import { listContained, readContained, removeContained, writeContained } from "./files.ts";

type Layer = { source: LibrarySource; root: string; prefix: string[] };
type Loaded = { definition?: AgentDefinition; error?: string };

const bundled = new Map<string, AgentDefinition>(Object.values(agentProfiles).map((profile) => [
  profile.id,
  { ...profile, tools: [...profile.tools], disallowedTools: [...profile.disallowedTools] },
]));

const maxReferenceFiles = 100;
const maxReferenceDepth = 3;
export type AgentReferences = { source: LibrarySource; files: string[] };

// Đường dẫn tương đối trong references/. Từ chối tuyệt đối, "..", "." và ký tự điều khiển trước khi chạm vào đĩa.
function referenceSegments(path: string) {
  const segments = path.split("/");
  if (!path || path.includes("\\") || /[\u0000-\u001f]/.test(path) || segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("Đường dẫn references không hợp lệ: chỉ dùng đường dẫn tương đối, không có '..'.");
  }
  return segments;
}

export function isAgentId(id: string) {
  return id.length <= maxIdLength && librarySlug.test(id) && !reservedAgentIds.includes(id);
}

export function createAgentLibrary(dataDir: string) {
  const custom: Layer = { source: "custom", root: dataDir, prefix: [] };
  const repoLayer = (cwd: string): Layer => ({ source: "repo", root: cwd, prefix: [".utracode"] });

  async function read({ source, root, prefix }: Layer, id: string) {
    const text = await readContained(root, [...prefix, "agents", id, "AGENT.md"]);
    if (text === undefined) return;
    const definition = parseAgentFile(id, text);
    // Tệp trong repo có thể đến từ nguồn chưa được tin cậy, nên không được tự cấp mode bypass.
    if (source === "repo" && definition.mode === "bypass") {
      throw new Error("Agent trong repo không được dùng mode bypass. Tạo bản tuỳ chỉnh trên host nếu cần mode này.");
    }
    return definition;
  }

  async function readLayer(layer: Layer) {
    const entries = await listContained(layer.root, [...layer.prefix, "agents"]);
    const loaded = new Map<string, Loaded>();
    await Promise.all(entries.map(async (entry) => {
      if (!entry.isDirectory() || !isAgentId(entry.name)) return;
      try {
        const definition = await read(layer, entry.name);
        if (definition) loaded.set(entry.name, { definition });
      } catch (error) {
        loaded.set(entry.name, { error: (error as Error).message });
      }
    }));
    return loaded;
  }

  // Liệt kê tệp thường trong references/ (đệ quy, bỏ liên kết tượng trưng).
  async function listReferenceFiles(layer: Layer, id: string, directory: string[] = [], depth = 1): Promise<string[]> {
    const entries = await listContained(layer.root, [...layer.prefix, "agents", id, "references", ...directory]);
    const files: string[] = [];
    for (const entry of entries) {
      const path = [...directory, entry.name];
      if (entry.isFile()) files.push(path.join("/"));
      else if (entry.isDirectory() && depth < maxReferenceDepth) files.push(...await listReferenceFiles(layer, id, path, depth + 1));
    }
    return files.slice(0, maxReferenceFiles);
  }

  // Lớp đầu tiên (repo, host, bản đi kèm) có tệp references của agent thắng toàn bộ, nên danh sách và nội dung luôn cùng một lớp.
  async function referenceLayer(id: string, cwd?: string) {
    if (!isAgentId(id)) throw new Error("ID agent không hợp lệ.");
    for (const layer of [...(cwd ? [repoLayer(cwd)] : []), custom]) {
      const files = await listReferenceFiles(layer, id);
      if (files.length) return { layer, files, source: layer.source };
    }
    const files = Object.keys(agentReferences[id] ?? {}).sort().slice(0, maxReferenceFiles);
    if (files.length) return { files, source: "bundled" as const };
  }

  // Thứ tự ưu tiên: repo, bản tuỳ chỉnh trên host, bản đi kèm plugin.
  async function resolveWithOrigin(id: string, cwd?: string) {
    if (!isAgentId(id)) return;
    const layers: LibrarySource[] = [];
    let winner: { source: LibrarySource; definition: AgentDefinition } | undefined;
    for (const layer of [...(cwd ? [repoLayer(cwd)] : []), custom]) {
      // Chỉ lớp đang có hiệu lực mới được báo lỗi. Lớp bị che khuất chỉ cần ghi nhận là có tồn tại.
      const definition = winner ? await read(layer, id).catch(() => true) : await read(layer, id);
      if (!definition) continue;
      layers.push(layer.source);
      if (definition !== true) winner ??= { source: layer.source, definition };
    }
    const fallback = bundled.get(id);
    if (fallback) {
      layers.push("bundled");
      winner ??= { source: "bundled", definition: fallback };
    }
    return winner && { ...winner, layers };
  }

  return {
    async list(cwd?: string): Promise<AgentSummary[]> {
      const merged = new Map<string, AgentSummary>();
      const add = (source: LibrarySource, id: string, { definition, error }: Loaded) => {
        const layers = [source, ...(merged.get(id)?.layers ?? [])];
        merged.set(id, definition
          ? { id, name: definition.name, notes: definition.notes, mode: definition.mode, source, layers }
          : { id, name: id, notes: "", source, layers, error });
      };
      for (const [id, definition] of bundled) add("bundled", id, { definition });
      for (const layer of [custom, ...(cwd ? [repoLayer(cwd)] : [])]) {
        for (const [id, loaded] of await readLayer(layer)) add(layer.source, id, loaded);
      }
      return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
    },

    async get(id: string, cwd?: string): Promise<AgentDetail> {
      const found = await resolveWithOrigin(id, cwd);
      if (!found) throw new Error(`Không có agent với ID "${id}".`);
      return { ...found.definition, source: found.source, layers: found.layers };
    },

    async save(input: AgentDefinition, overwrite: boolean): Promise<AgentDetail> {
      const definition = agentDefinition.parse(input);
      if (reservedAgentIds.includes(definition.id)) {
        throw new Error(`ID "${definition.id}" được plugin dùng riêng. Chọn ID khác.`);
      }
      const text = serializeAgentFile(definition);
      // Đọc lại để bảo đảm tệp đã ghi cho đúng định nghĩa người dùng nhập.
      const saved = parseAgentFile(definition.id, text);
      if (JSON.stringify(saved) !== JSON.stringify({ ...definition, systemPrompt: definition.systemPrompt.trim() })) {
        throw new Error("Không ghi được agent vì nội dung không giữ nguyên sau khi lưu.");
      }
      await writeContained(dataDir, ["agents", definition.id, "AGENT.md"], text, overwrite);
      return this.get(definition.id);
    },

    async remove(id: string) {
      if (!isAgentId(id)) throw new Error("ID agent không hợp lệ.");
      return removeContained(dataDir, ["agents", id, "AGENT.md"], true);
    },

    async references(id: string, cwd?: string): Promise<AgentReferences | undefined> {
      const found = await referenceLayer(id, cwd);
      return found && { source: found.source, files: found.files };
    },

    // Trả undefined khi agent không có references hoặc tệp không tồn tại.
    async readReference(id: string, path: string, cwd?: string) {
      const segments = referenceSegments(path);
      const found = await referenceLayer(id, cwd);
      if (!found) return;
      const text = found.layer
        ? await readContained(found.layer.root, [...found.layer.prefix, "agents", id, "references", ...segments])
        : Object.hasOwn(agentReferences[id] ?? {}, segments.join("/")) ? agentReferences[id][segments.join("/")] : undefined;
      return text === undefined ? undefined : { source: found.source, text, files: found.files };
    },

    // Trả undefined khi không có agent. Báo lỗi khi bản trong repo hoặc trên host không hợp lệ.
    async resolve(id: string, cwd?: string) {
      return (await resolveWithOrigin(id, cwd))?.definition;
    },

    // Định nghĩa đang có hiệu lực của agent plugin. Bản tuỳ chỉnh lỗi được thay bằng bản đi kèm nếu có.
    async hostDefinitions() {
      const definitions = new Map(bundled);
      for (const [id, { definition }] of await readLayer(custom)) {
        if (definition) definitions.set(id, definition);
      }
      return [...definitions.values()];
    },
  };
}

export type AgentLibrary = ReturnType<typeof createAgentLibrary>;
