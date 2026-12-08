import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  deleteMemoryTopicRpc, listMemoryRpc, memorySettingsRpc, readMemoryTopicRpc, saveMemoryNotesRpc, saveMemorySettingsRpc,
  saveMemoryTopicRpc,
} from "../../shared/memory.ts";
import type { Settings } from "../library/settings.ts";
import {
  deleteTopic, memoryDir, projectMemoryLocation, readMemoryNotes, readMemorySnapshot, readTopic, writeMemoryNotes, writeTopic,
} from "./store.ts";

type HandlerContext = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1];

// Màn Settings xem và sửa được memory cả khi đang tắt; tắt chỉ bỏ memory khỏi agent.
async function locate({ paseo }: HandlerContext, workspaceId: string) {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace?.projectRootPath) throw new Error("Không tìm thấy project của workspace đã chọn.");
  return projectMemoryLocation(workspace.projectRootPath);
}

export function registerMemoryRpc(server: Pick<PluginServerContext, "handle">, settings: Pick<Settings, "projectMemoryEnabled" | "saveProjectMemoryEnabled">) {
  server.handle(memorySettingsRpc, async () => ({ enabled: await settings.projectMemoryEnabled() }));
  server.handle(saveMemorySettingsRpc, async ({ enabled }) => ({ enabled: await settings.saveProjectMemoryEnabled(enabled) }));
  server.handle(listMemoryRpc, async ({ workspaceId }, context) => {
    const location = await locate(context, workspaceId);
    const { topics } = await readMemorySnapshot(location);
    return { dir: memoryDir(location), notes: await readMemoryNotes(location), topics };
  });
  server.handle(readMemoryTopicRpc, async ({ workspaceId, file }, context) => {
    const topic = await readTopic(await locate(context, workspaceId), file);
    // Bỏ dòng trống ngay sau header để form không hiện dòng thừa; formatTopic cũng bỏ khi ghi.
    const body = topic.body.replace(/^\s*\n/, "");
    return topic.status === "ok"
      ? { status: "ok" as const, file, ...topic.meta, body }
      : { status: "invalid" as const, file, problem: topic.problem, body };
  });
  server.handle(saveMemoryNotesRpc, async ({ workspaceId, notes }, context) => {
    await writeMemoryNotes(await locate(context, workspaceId), notes);
    return { saved: true as const };
  });
  server.handle(saveMemoryTopicRpc, async ({ workspaceId, topic: { file, body, ...meta }, create }, context) => {
    await writeTopic(await locate(context, workspaceId), file, { meta, body }, { create });
    return { saved: true as const };
  });
  server.handle(deleteMemoryTopicRpc, async ({ workspaceId, file }, context) => {
    await deleteTopic(await locate(context, workspaceId), file);
    return { deleted: true as const };
  });
}
