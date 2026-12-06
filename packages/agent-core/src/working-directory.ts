// Working-directory selection for one file-backed conversation. Project paths come from the shell's
// validated registry; an omitted project preserves the original mode-specific fallback.

import { isAbsolute, join } from "node:path";
import type { AgentMode } from "./protocol.js";

export function conversationCwd(mode: AgentMode, projectPath: string | undefined, workspaceDir: string, agentDir: string): string {
  if (projectPath !== undefined) {
    if (!isAbsolute(projectPath)) throw new Error("Invalid project working directory");
    return projectPath;
  }
  return mode === "local" ? workspaceDir : join(agentDir, "chat-cwd");
}

export function assertConversationProject(existing: string | null, incoming: string | undefined): void {
  if (existing !== (incoming ?? null)) throw new Error("同一会话不能切换项目，请选择项目后使用新对话");
}
