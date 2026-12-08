import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Hợp đồng client/server cho tab Memory. Định dạng tệp và giới hạn ở server/memory/store.ts.
export const memoryFileName = z.string().trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/, "Tên tệp Markdown phẳng, ví dụ decisions.md.");
const line = (max: number) => z.string().trim().min(1, "Không được để trống.").max(max, `Tối đa ${max} ký tự.`)
  .refine((value) => !/[\r\n]/.test(value), "Phải nằm trên một dòng.");
const metadata = z.record(z.string(), z.unknown());
const scope = { workspaceId: z.string().min(1) };

export const memoryTopicEntry = z.union([
  z.object({ file: z.string(), status: z.literal("ok"), name: z.string(), description: z.string(), metadata: metadata.optional() }),
  z.object({ file: z.string(), status: z.literal("invalid"), problem: z.string() }),
]);
export type MemoryTopicEntry = z.output<typeof memoryTopicEntry>;

export const memoryTopicDraft = z.object({
  file: memoryFileName.refine((file) => file.toLowerCase() !== "memory.md", "MEMORY.md là mục lục, không phải topic."),
  name: line(120),
  description: line(300),
  metadata: metadata.optional(),
  body: z.string(),
});
export type MemoryTopicDraft = z.output<typeof memoryTopicDraft>;

export const memorySettingsRpc = defineRpc({
  name: "memory.settings.get",
  input: z.object({}),
  output: z.object({ enabled: z.boolean() }),
});
export const saveMemorySettingsRpc = defineRpc({
  name: "memory.settings.save",
  input: z.object({ enabled: z.boolean() }),
  output: z.object({ enabled: z.boolean() }),
});
export const listMemoryRpc = defineRpc({
  name: "memory.list",
  input: z.object(scope),
  output: z.object({ dir: z.string(), notes: z.string().nullable(), topics: z.array(memoryTopicEntry) }),
});
export const readMemoryTopicRpc = defineRpc({
  name: "memory.read",
  input: z.object({ ...scope, file: memoryFileName }),
  output: z.union([
    z.object({ status: z.literal("ok"), file: z.string(), name: z.string(), description: z.string(), metadata: metadata.optional(), body: z.string() }),
    z.object({ status: z.literal("invalid"), file: z.string(), problem: z.string(), body: z.string() }),
  ]),
});
export const saveMemoryNotesRpc = defineRpc({
  name: "memory.notes.save",
  input: z.object({ ...scope, notes: z.string() }),
  output: z.object({ saved: z.literal(true) }),
});
export const saveMemoryTopicRpc = defineRpc({
  name: "memory.topic.save",
  // create: từ chối khi topic đã có, để form tạo mới không ghi đè topic cũ.
  input: z.object({ ...scope, topic: memoryTopicDraft, create: z.boolean().optional() }),
  output: z.object({ saved: z.literal(true) }),
});
export const deleteMemoryTopicRpc = defineRpc({
  name: "memory.topic.delete",
  input: z.object({ ...scope, file: memoryFileName }),
  output: z.object({ deleted: z.literal(true) }),
});
