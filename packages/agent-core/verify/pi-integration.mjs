// Phase 1 verification: embed the pi SDK with every coding-agent default behaviour switched off.
// Run from the repo root:
//   node packages/agent-core/verify/pi-integration.mjs
// Needs DEEPSEEK_API_KEY (read from the environment, or from .env at the repo root).
//
// Checks:
//   A  only the tools we register are active (no bash/read/edit/write)
//   B  no discovered extensions, skills, prompt templates, themes or context files
//   C  the model calls a custom tool directly
//   D  a tool_call handler can block a tool call before execution
//   E  codemode: the model writes a script that calls the tool 20 times in a loop
//   F  the permission gate also covers tool calls made from inside a codemode script

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  createCodemodeExtension,
} from "@earendil-works/pi-coding-agent";

const TOOL = "record_fill";
const EXPECTED_TOOLS = [TOOL, "codemode"].sort();
// Placeholder persona for the verification run; the real one is written in a later phase.
const SYSTEM_PROMPT = "You are a web browser agent. You help the user complete tasks in the browser.";
// Fragments of pi's default coding-agent prompt that must never reach the model.
const LEAK_MARKERS = ["coding assistant", "Pi documentation", "<docs>", "<rules>", "Show file paths", "AGENTS.md"];
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

function loadDotEnv() {
  const p = join(process.cwd(), ".env");
  if (existsSync(p)) process.loadEnvFile(p);
}

const fillLog = [];
const blocked = [];

// In-memory credential store (the host owns credential storage; nothing touches ~/.pi).
function memoryCredentials(initial) {
  const entries = new Map(initial);
  return {
    async read(providerId) {
      return entries.get(providerId);
    },
    async list() {
      return [...entries].map(([providerId, c]) => ({ providerId, type: c.type }));
    },
    async modify(providerId, fn) {
      const next = await fn(entries.get(providerId));
      if (next) entries.set(providerId, next);
      else entries.delete(providerId);
      return next;
    },
    async delete(providerId) {
      entries.delete(providerId);
    },
  };
}

// A custom tool plus the permission gate, both registered as a pi extension.
const browserToolsExtension = (pi) => {
  pi.registerTool({
    name: TOOL,
    label: "Record fill",
    description: "Records that one form field was filled. Call once per field.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" }, value: { type: "string" } },
      required: ["name", "value"],
    },
    async execute(_id, input) {
      fillLog.push(input);
      return { content: [{ type: "text", text: `recorded ${input.name}` }], details: {} };
    },
  });
  pi.on("tool_call", (event) => {
    if (event.toolName === TOOL && String(event.input.name).includes("BLOCK")) {
      blocked.push(event.input.name);
      return { block: true, reason: "blocked by permission gate" };
    }
  });
};

async function runPrompt(session, text) {
  const executions = [];
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "tool_execution_end") {
      executions.push({ tool: event.toolName, isError: Boolean(event.isError) });
    }
  });
  try {
    await session.prompt(text);
    return { text: session.getLastAssistantText() ?? "", executions };
  } finally {
    unsubscribe();
  }
}

async function main() {
  loadDotEnv();
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not set");

  // Empty throwaway directories so nothing is read from or written to ~/.pi or the real cwd.
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-pi-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-pi-cwd-"));

  const modelRuntime = await ModelRuntime.create({
    credentials: memoryCredentials([['deepseek', { type: "api_key", key: apiKey }]]),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const models = await modelRuntime.getAvailable("deepseek");
  const model = models.find((m) => m.id.includes("flash")) ?? models[0];
  if (!model) throw new Error("no deepseek model available");
  console.log(`model: ${model.provider}/${model.id}`);

  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: SYSTEM_PROMPT,
    extensionFactories: [browserToolsExtension, createCodemodeExtension({ mode: "on" })],
  });
  await resourceLoader.reload();

  const { session, extensionsResult } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(cwd),
    tools: [TOOL, "codemode"],
  });

  try {
    // A: active tool set
    const active = [...session.getActiveToolNames()].sort();
    record("A active tools", JSON.stringify(active) === JSON.stringify(EXPECTED_TOOLS), active.join(", "));

    // B: discovered resources
    const extensionNames = extensionsResult.extensions.map((e) => e.name ?? e.path ?? "?");
    const resourceErrors = extensionsResult.errors.length;
    const prompt = session.systemPrompt ?? "";
    console.log("----- system prompt -----");
    console.log(prompt);
    console.log("------------------------");
    const leaksCodingDefaults = LEAK_MARKERS.filter((s) => prompt.includes(s));
    record("B extensions loaded", extensionNames.length === 2, extensionNames.join(", "));
    record("B no resource errors", resourceErrors === 0, `${resourceErrors} errors`);
    record(
      "B system prompt free of coding defaults",
      leaksCodingDefaults.length === 0,
      `len=${prompt.length}; found=[${leaksCodingDefaults.join(", ")}]`,
    );

    // C: direct tool call
    fillLog.length = 0;
    const c = await runPrompt(
      session,
      `Call the ${TOOL} tool exactly 3 times, once for each of: name=A value=1, name=B value=2, name=C value=3. Then reply with the single word DONE.`,
    );
    const cCount = c.executions.filter((e) => e.tool === TOOL && !e.isError).length;
    record(
      "C custom tool called directly",
      cCount === 3 && fillLog.length === 3,
      `executions=${cCount}; reply="${c.text.trim().slice(0, 40)}"`,
    );

    // D: block via tool_call
    fillLog.length = 0;
    const d = await runPrompt(
      session,
      `Call the ${TOOL} tool once with name=BLOCK_ME value=x. If it is refused, do not retry and reply with the single word REFUSED.`,
    );
    const dExecuted = d.executions.filter((e) => e.tool === TOOL && !e.isError).length;
    record(
      "D permission gate blocks",
      blocked.length === 1 && dExecuted === 0,
      `blocked=${blocked.length}; executed=${dExecuted}; reply="${d.text.trim().slice(0, 40)}"`,
    );

    // E: codemode loop
    fillLog.length = 0;
    const e = await runPrompt(
      session,
      `Use codemode to write one script that calls tools.${TOOL} in a loop for i from 1 to 20 with name=row_i and value=i (i as a string). Do not call ${TOOL} directly. Then reply with the single word DONE.`,
    );
    const eCodemode = e.executions.filter((x) => x.tool === "codemode").length;
    const eCount = fillLog.length;
    const unique = new Set(fillLog.map((f) => f.name)).size;
    record(
      "E codemode loop of 20",
      eCodemode >= 1 && eCount === 20 && unique === 20,
      `codemode runs=${eCodemode}; tool calls=${eCount}; unique=${unique}; reply="${e.text.trim().slice(0, 40)}"`,
    );

    // F: gate covers sandboxed calls
    fillLog.length = 0;
    blocked.length = 0;
    const f = await runPrompt(
      session,
      `Use codemode to write one script that calls tools.${TOOL} exactly twice: first with name=BLOCK_ME value=x, then with name=AFTER value=y. Do not call ${TOOL} directly. Then reply with the single word DONE.`,
    );
    const fBlocked = blocked.length;
    const fExecuted = fillLog.map((x) => x.name);
    record(
      "F gate covers codemode calls",
      fBlocked === 1 && fExecuted.length === 1 && fExecuted[0] === "AFTER",
      `blocked=${fBlocked}; executed=[${fExecuted.join(", ")}]; reply="${f.text.trim().slice(0, 40)}"`,
    );
  } finally {
    session.dispose();
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
