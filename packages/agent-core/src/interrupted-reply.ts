// Salvages interrupted replies. pi-ai's transformMessages drops assistant turns with stopReason
// "aborted" from the next request's context (they are incomplete and replaying them can break
// provider APIs), so after the user stops a reply the model cannot see what it already wrote and
// "继续" restarts from scratch. This re-injects the interrupted draft as a custom message (user
// role on the wire, display: false so it stays out of the UI), persisted with the session file.

import type { AgentSession } from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "interrupted-reply";

/** If the conversation's last assistant turn was aborted with visible text and has not been
 * salvaged yet, appends the partial text as a custom message so the next prompt continues from
 * it. Runs lazily before each prompt: the check works against a session reloaded from disk, so a
 * kill of the agent process loses nothing. */
export async function salvageInterruptedReply(session: AgentSession): Promise<void> {
  const messages = session.messages;
  const lastAssistant = messages.findLastIndex((m) => m.role === "assistant");
  if (lastAssistant < 0) return;
  const aborted = messages[lastAssistant]!;
  if (aborted.role !== "assistant" || aborted.stopReason !== "aborted") return;
  if (messages.slice(lastAssistant + 1).some((m) => m.role === "custom" && m.customType === CUSTOM_TYPE)) return;
  const text = aborted.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("")
    .trim();
  if (!text) return;
  await session.sendCustomMessage({
    customType: CUSTOM_TYPE,
    content: `(The reply below was interrupted before completion. If the user asks to continue, resume from this partial text instead of starting over.)\n\n${text}`,
    display: false,
    details: undefined,
  });
}
