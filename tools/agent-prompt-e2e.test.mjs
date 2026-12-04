// End-to-end prompt tests against local fake HTTP servers, through the real OAB session factory
// (createBrowserAgentSession) and the real pi agent loop (session.prompt): openai-completions and
// anthropic-messages wire paths, auth headers (Bearer / x-api-key / Anthropic-Bearer / keyless
// local endpoint), streamed plain replies, and one tool-call round trip per protocol. No real
// provider is contacted. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

// agent-core's internal imports use .js specifiers (the tsc build maps them to .ts); plain Node
// needs this hook, so the import of the session factory stays dynamic.
register("./ts-resolve.mjs", import.meta.url);
const { createBrowserAgentSession } = await import("../packages/agent-core/src/index.ts");

/** Tool calls the echo extension executed, shared per session. */
const echoCalls = [];

/** A minimal pi extension with one tool, so the agent loop can perform a real round trip. */
function echoExtension(pi) {
  pi.registerTool({
    name: "echo",
    label: "Echo",
    description: "Returns its input text unchanged.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_toolCallId, params) {
      echoCalls.push(params.text);
      return { content: [{ type: "text", text: `echo: ${params.text}` }], details: {} };
    },
  });
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

/** Records method/path/auth headers/body of every request, then answers from the script: entry i
 * answers request i+1; beyond the script the last entry repeats, so unexpected extra turns still
 * get a valid response instead of hanging the loop. */
function scriptedServer(script) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        body = { raw };
      }
      requests.push({
        method: req.method,
        path: new URL(req.url, "http://127.0.0.1").pathname,
        authorization: req.headers.authorization ?? null,
        xApiKey: req.headers["x-api-key"] ?? null,
        anthropicVersion: req.headers["anthropic-version"] ?? null,
        body,
      });
      const turn = script[Math.min(requests.length - 1, script.length - 1)];
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.end(turn);
    });
  });
  return { server, requests };
}

// ---------------------------------------------------------------- OpenAI wire format

function openaiText(text) {
  const chunks = [
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

function openaiToolCall() {
  const chunks = [
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-echo", type: "function", function: { name: "echo", arguments: "" } }] }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ text: "帮我回声" }) } }] }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

// ---------------------------------------------------------------- Anthropic wire format

function anthropicEvents(events) {
  return events.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

function anthropicText(text) {
  return anthropicEvents([
    { event: "message_start", data: { type: "message_start", message: { id: "msg_test", usage: { input_tokens: 10, output_tokens: 0 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 10, output_tokens: 6 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
}

function anthropicToolCall() {
  return anthropicEvents([
    { event: "message_start", data: { type: "message_start", message: { id: "msg_test", usage: { input_tokens: 10, output_tokens: 0 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_echo", name: "echo", input: {} } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ text: "帮我回声" }) } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 10, output_tokens: 8 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
}

// ---------------------------------------------------------------- session factory

const REPLY = { openai: "你好，普通回复", anthropic: "你好，Claude 回复" };

async function newSession({ api, authStyle, apiKey, script, providerId }) {
  const { server, requests } = scriptedServer(script);
  const baseUrl = await listen(server);
  // The OpenAI SDK appends /chat/completions to the base; Anthropic's appends /v1/messages.
  const providerBaseUrl = api === "openai-completions" ? `${baseUrl}/v1` : baseUrl;
  const agentDir = mkdtempSync(join(tmpdir(), "oab-e2e-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "oab-e2e-cwd-"));
  const session = await createBrowserAgentSession({
    cwd,
    agentDir,
    provider: {
      id: providerId,
      name: "E2E Provider",
      model: "e2e-model",
      custom: {
        baseUrl: providerBaseUrl,
        api,
        ...(authStyle ? { authStyle } : {}),
        models: [{ id: "e2e-model", name: "E2E Model" }],
      },
    },
    apiKey,
    systemPrompt: "You are a web browser agent.",
    extensions: [echoExtension],
    tools: ["echo"],
  });
  return { session, requests, server, close: () => session.dispose() };
}

function checkCompletion(session, expected) {
  const last = session.messages.findLast((message) => message.role === "assistant");
  assert.ok(last, "an assistant message exists");
  assert.notEqual(last.stopReason, "error", `model call failed: ${last.errorMessage ?? ""}`);
  assert.equal(session.getLastAssistantText(), expected);
}

const openaiBase = { api: "openai-completions", providerId: "custom-openai-e2e" };
const anthropicBase = { api: "anthropic-messages", providerId: "custom-anthropic-e2e" };

test("openai-completions: correct path, Bearer auth and a streamed plain reply", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.openai);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].path, "/v1/chat/completions");
    assert.equal(requests[0].authorization, "Bearer sk-openai-e2e");
    assert.equal(requests[0].body.model, "e2e-model");
  } finally {
    close();
    server.close();
  }
});

test("openai-completions: one tool call runs the tool and the loop continues", async () => {
  const callsBefore = echoCalls.length;
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "sk-openai-e2e",
    script: [openaiToolCall(), openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("调用 echo 工具");
    checkCompletion(session, REPLY.openai);
    assert.deepEqual(echoCalls.slice(callsBefore), ["帮我回声"]);
    assert.equal(requests.length, 2, "the tool result triggers exactly one follow-up request");
    assert.equal(requests[0].path, "/v1/chat/completions");
    // The follow-up request carries the tool result back to the model.
    assert.ok(JSON.stringify(requests[1].body).includes("echo: 帮我回声"), "tool result reaches the provider");
    assert.equal(requests[0].authorization, "Bearer sk-openai-e2e");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: default auth sends x-api-key (and no Authorization) on /v1/messages", async () => {
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    apiKey: "ant-key-e2e",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.anthropic);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].path, "/v1/messages");
    assert.equal(requests[0].xApiKey, "ant-key-e2e");
    assert.equal(requests[0].authorization, null);
    assert.equal(requests[0].anthropicVersion, "2023-06-01");
    assert.equal(requests[0].body.model, "e2e-model");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: one tool call runs the tool and the loop continues", async () => {
  const callsBefore = echoCalls.length;
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    apiKey: "ant-key-e2e",
    script: [anthropicToolCall(), anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("调用 echo 工具");
    checkCompletion(session, REPLY.anthropic);
    assert.deepEqual(echoCalls.slice(callsBefore), ["帮我回声"]);
    assert.equal(requests.length, 2, "the tool result triggers exactly one follow-up request");
    assert.equal(requests[0].path, "/v1/messages");
    assert.ok(JSON.stringify(requests[1].body).includes("echo: 帮我回声"), "tool result reaches the provider");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: bearer authStyle sends Authorization: Bearer", async () => {
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    authStyle: "bearer",
    apiKey: "ant-bearer-e2e",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.anthropic);
    // Bearer gateways need Authorization; pi's client may additionally attach the key as x-api-key,
    // so only the required header is asserted here.
    assert.equal(requests[0].authorization, "Bearer ant-bearer-e2e");
  } finally {
    close();
    server.close();
  }
});

test("anthropic-messages: a keyless local endpoint works without Authorization", async () => {
  // Regression: registration used to set authHeader (Bearer) unconditionally for bearer-style
  // providers, and pi rejects authHeader without a key ("requires a resolved API key"). A keyless
  // endpoint now resolves and the request carries no Authorization header.
  const { session, requests, close, server } = await newSession({
    ...anthropicBase,
    authStyle: "bearer",
    apiKey: "",
    script: [anthropicText(REPLY.anthropic)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.anthropic);
    assert.equal(requests.length, 1, "the request actually reaches the endpoint");
    assert.equal(requests[0].authorization, null, "no Authorization header without a key");
  } finally {
    close();
    server.close();
  }
});

test("openai-completions: a keyless local endpoint also completes", async () => {
  const { session, requests, close, server } = await newSession({
    ...openaiBase,
    apiKey: "",
    script: [openaiText(REPLY.openai)],
  });
  try {
    await session.prompt("打个招呼");
    checkCompletion(session, REPLY.openai);
    assert.equal(requests.length, 1, "the request actually reaches the endpoint");
  } finally {
    close();
    server.close();
  }
});
