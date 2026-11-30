import { z } from "zod";

export const MAX_PLUGIN_INPUT = 64 * 1024;
export const MAX_PLUGIN_OUTPUT = 32 * 1024;
export const MAX_PLUGIN_SOURCE = 128 * 1024;

const localId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const pluginId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}(?:\.[a-z0-9][a-z0-9-]{0,39}){1,3}$/);
export const visibleLabel = z.string().trim().min(1).max(48).regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const actionSchema = z.strictObject({ pluginId, command: localId });
export const targetSchema = z.strictObject({ tabId: localId.optional() });
export type CommandTarget = z.infer<typeof targetSchema>;
const placement = z.strictObject({ label: visibleLabel, command: localId });
const menu = placement.extend({ slot: z.enum(["application", "tabContext"]) });

export const manifestSchema = z.strictObject({
  id: pluginId,
  name: visibleLabel,
  version: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-zA-Z0-9.-]{1,32})?$/),
  apiVersion: z.literal(1),
  entry: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\.js$/),
  capabilities: z.array(z.literal("tabs.read")).max(1),
  contributes: z.strictObject({
    commands: z.array(z.strictObject({ id: localId, target: z.enum(["none", "tab"]) })).min(1).max(24),
    ui: z.strictObject({
      menus: z.array(menu).max(12).optional(),
      toolbar: z.array(placement).max(4).optional(),
    }).optional(),
  }),
}).superRefine((manifest, ctx) => {
  const { commands, ui } = manifest.contributes;
  const targets = new Set(commands.map(({ id }) => id));
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  if (targets.size !== commands.length) issue("命令 ID 不能重复");
  if (commands.some(({ target }) => target === "tab") && !manifest.capabilities.includes("tabs.read")) {
    issue("以标签为目标的命令需要 tabs.read");
  }
  for (const { command } of [...(ui?.toolbar ?? []), ...(ui?.menus ?? [])]) {
    if (!targets.has(command)) issue(`命令 ${command} 未声明`);
  }
});

export type PluginManifest = z.infer<typeof manifestSchema>;
export type PluginMenu = NonNullable<NonNullable<PluginManifest["contributes"]["ui"]>["menus"]>[number];
export const outputSchema = z.strictObject({ state: z.json() });
