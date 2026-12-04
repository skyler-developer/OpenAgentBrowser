// Discovery-request resolution tests (main/discovery-request.ts, Electron-free): the renderer's own
// key wins over any stored one, a stored key is attached only for the exact saved custom endpoint
// (attacker-changed baseUrl/api/authStyle must not reach the key store), the resolved request never
// carries providerId, and malformed URLs give an actionable Chinese error. Run with: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { parseDiscoverRequest, resolveDiscoverRequest } = await import("../apps/desktop/src/main/discovery-request.ts");

const PROVIDER = {
  id: "custom-openai",
  name: "网关",
  baseUrl: "https://gateway.example.com/v1",
  api: "openai-completions",
  models: [{ id: "m1" }],
};

/** Records every loadApiKey call so tests can prove the key store is never reached on refusals. */
function source(providers = [PROVIDER], key = "sk-stored-secret") {
  const calls = [];
  return {
    calls,
    keySource: {
      customProviders: providers,
      loadApiKey: async (providerId) => {
        calls.push(providerId);
        return key;
      },
    },
  };
}

test("an explicit new key wins and the stored key is never even loaded", async () => {
  const { calls, keySource } = source();
  const request = await resolveDiscoverRequest(
    { api: "openai-completions", baseUrl: "https://other.example.com/v1", apiKey: "sk-fresh", providerId: "custom-openai" },
    keySource,
  );
  assert.deepEqual(request, { api: "openai-completions", baseUrl: "https://other.example.com/v1", apiKey: "sk-fresh" });
  assert.deepEqual(calls, []);
});

test("a matching provider reuses its stored key, and providerId never crosses to the worker", async () => {
  const { calls, keySource } = source();
  const request = await resolveDiscoverRequest(
    { api: "openai-completions", baseUrl: "https://gateway.example.com/v1", providerId: "custom-openai" },
    keySource,
  );
  assert.deepEqual(request, { api: "openai-completions", baseUrl: "https://gateway.example.com/v1", apiKey: "sk-stored-secret" });
  assert.deepEqual(calls, ["custom-openai"]);
  assert.ok(!("providerId" in request));
});

test("an attacker-changed baseUrl cannot fetch the stored key", async () => {
  const { calls, keySource } = source();
  await assert.rejects(
    () => resolveDiscoverRequest(
      { api: "openai-completions", baseUrl: "https://evil.example.com/v1", providerId: "custom-openai" },
      keySource,
    ),
    /供应商配置已变化/u,
  );
  assert.deepEqual(calls, []);
});

test("a changed api or authStyle is also refused before any key load", async () => {
  const changedApi = source();
  await assert.rejects(
    () => resolveDiscoverRequest(
      { api: "anthropic-messages", baseUrl: "https://gateway.example.com/v1", providerId: "custom-openai" },
      changedApi.keySource,
    ),
    /供应商配置已变化/u,
  );
  assert.deepEqual(changedApi.calls, []);

  const anthropic = source([{ ...PROVIDER, id: "custom-claude", api: "anthropic-messages", authStyle: "bearer" }]);
  await assert.rejects(
    () => resolveDiscoverRequest(
      { api: "anthropic-messages", baseUrl: "https://gateway.example.com/v1", providerId: "custom-claude", authStyle: "x-api-key" },
      anthropic.keySource,
    ),
    /供应商配置已变化/u,
  );
  assert.deepEqual(anthropic.calls, []);

  const matching = await resolveDiscoverRequest(
    { api: "anthropic-messages", baseUrl: "https://gateway.example.com/v1", providerId: "custom-claude", authStyle: "bearer" },
    source([{ ...PROVIDER, id: "custom-claude", api: "anthropic-messages", authStyle: "bearer" }]).keySource,
  );
  assert.equal(matching.apiKey, "sk-stored-secret");
});

test("a request without providerId is passed through with no key lookup", async () => {
  const { calls, keySource } = source();
  const request = await resolveDiscoverRequest({ api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" }, keySource);
  assert.deepEqual(request, { api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" });
  assert.deepEqual(calls, []);
});

test("an unknown providerId is refused, not treated as keyless", async () => {
  const { calls, keySource } = source();
  await assert.rejects(
    () => resolveDiscoverRequest({ api: "openai-completions", baseUrl: "https://gateway.example.com/v1", providerId: "custom-gone" }, keySource),
    /供应商配置已变化/u,
  );
  assert.deepEqual(calls, []);
});

test("a missing stored key resolves to an empty key, not an error", async () => {
  const { keySource } = source([PROVIDER], null);
  const request = await resolveDiscoverRequest(
    { api: "openai-completions", baseUrl: "https://gateway.example.com/v1", providerId: "custom-openai" },
    keySource,
  );
  assert.deepEqual(request, { api: "openai-completions", baseUrl: "https://gateway.example.com/v1", apiKey: "" });
});

test("malformed requests are rejected with actionable errors", async () => {
  const { keySource } = source();
  await assert.rejects(async () => parseDiscoverRequest("not an object"), /无效的模型发现请求/u);
  await assert.rejects(async () => parseDiscoverRequest({ api: "weird", baseUrl: "https://example.com" }), /无效的 API 格式/u);
  await assert.rejects(
    () => resolveDiscoverRequest({ api: "openai-completions", baseUrl: "not a url" }, keySource),
    /Base URL 不是合法地址/u,
  );
  await assert.rejects(
    async () => parseDiscoverRequest({ api: "openai-completions", baseUrl: "ftp://example.com/v1" }),
    /必须是 http\(s\) 地址/u,
  );
  await assert.rejects(
    async () => parseDiscoverRequest({ api: "openai-completions", baseUrl: "https://user:pass@example.com/v1" }),
    /必须是 http\(s\) 地址/u,
  );
  await assert.rejects(
    async () => parseDiscoverRequest({ api: "openai-completions", baseUrl: "https://example.com/v1", providerId: "deepseek" }),
    /无效的自定义供应商 ID/u,
  );
  await assert.rejects(
    async () => parseDiscoverRequest({ api: "openai-completions", baseUrl: "https://example.com/v1", authStyle: "digest" }),
    /无效的鉴权方式/u,
  );
});
