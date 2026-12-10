import type { PluginServerContext } from "@getpaseo/plugin/server";
import { autoResumeStatusRpc, cancelAutoResumeRpc, saveAutoResumeRpc } from "../../shared/auto-resume.ts";
import type { AutoResume } from "./index.ts";

export function registerAutoResumeRpc(server: Pick<PluginServerContext, "handle">, autoResume: AutoResume) {
  server.handle(autoResumeStatusRpc, () => autoResume.status());
  server.handle(saveAutoResumeRpc, async ({ enabled }) => {
    await autoResume.setEnabled(enabled);
    return autoResume.status();
  });
  server.handle(cancelAutoResumeRpc, async ({ id }) => {
    await autoResume.cancel(id);
    return autoResume.status();
  });
}
