// Verification: the chat-mode session exposes pi's read tool (for the per-tab network logs, ADR 0008) and
// nothing else beyond the chat tool list, and both prompts carry the log directory instead of the
// placeholder. No model call is made, so no API key is needed.
// Run from the repo root after `pnpm build`:
//   node packages/agent-core/verify/network-log-session.mjs

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CHAT_PROMPT, CHAT_TOOL_NAMES, LOCAL_PROMPT, COMPUTER_TOOL_NAMES, createBrowserAgentSession, withNetworkLog } from "@pibrowser/agent-core";

const NETWORK_DIR = "/tmp/pibrowser-network-w-1";
const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

async function main() {
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-netlog-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-netlog-cwd-"));
  const provider = { id: "deepseek", name: "DeepSeek", model: "" };
  const modelRuntime = await ModelRuntime.create({
    credentials: { read: async () => ({ type: "api_key", key: "dummy" }), list: async () => [], modify: async () => undefined, delete: async () => {} },
    modelsPath: null,
    refreshOnCreate: false,
  });
  const models = await modelRuntime.getAvailable("deepseek");
  provider.model = models[0].id;

  const session = await createBrowserAgentSession({
    cwd,
    agentDir,
    provider,
    apiKey: "dummy",
    systemPrompt: withNetworkLog(CHAT_PROMPT, NETWORK_DIR),
    extensions: [],
    tools: [...CHAT_TOOL_NAMES],
  });
  const active = session.getActiveToolNames().sort();
  record("chat mode has read", active.includes("read"), active.join(","));
  record("chat mode has none of bash/write/edit", !COMPUTER_TOOL_NAMES.some((t) => t !== "read" && active.includes(t)));
  record("chat prompt names the log directory", session.systemPrompt.includes(NETWORK_DIR), NETWORK_DIR);
  record("chat prompt has no placeholder left", !session.systemPrompt.includes("__NETWORK_LOG__"));
  record("local prompt names the log directory", withNetworkLog(LOCAL_PROMPT, NETWORK_DIR).includes(NETWORK_DIR));
  session.dispose();
  await modelRuntime.dispose?.();
  rmSync(agentDir, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
