import { test } from "node:test";
import assert from "node:assert/strict";
import { providerIdOfBackend, providerMismatch } from "../lib/apps-upstream.ts";

const base = { modelName: "groq-fast", newGroup: false, groupBackends: ["groq/llama"] };

test("由後端模型認出供應商", () => {
  assert.equal(providerIdOfBackend("groq/openai/gpt-oss"), "groq");
  assert.equal(providerIdOfBackend("vertex_ai/gemini-x"), null);
  assert.equal(providerIdOfBackend(undefined), null);
});

test("沒有前綴的常見命名認得出供應商", () => {
  for (const m of ["gpt-4o", "o1", "o3-mini", "o4-mini"]) assert.equal(providerIdOfBackend(m), "openai", m);
  assert.equal(providerIdOfBackend("claude-sonnet-4-5"), "anthropic");
  // 沒有前綴的 gemini- 在 LiteLLM 走 Vertex，不能當成 Google AI Studio 收金鑰。
  assert.equal(providerIdOfBackend("gemini-2.5-pro"), null);
  assert.equal(providerIdOfBackend("my-local-model"), null);
});

test("同一個模型名稱混用兩家時，其中一家相符就允許", () => {
  const mixed = { ...base, groupBackends: ["groq/llama", "openai/gpt-4o"] };
  assert.equal(providerMismatch({ ...mixed, provider: "groq", backendModel: "groq/llama" }), null);
  assert.equal(providerMismatch({ ...mixed, provider: "openai", backendModel: "openai/gpt-4o" }), null);
  assert.ok(providerMismatch({ ...mixed, provider: "gemini", backendModel: "gemini/flash" }));
});

test("Gemini 金鑰不能加進 Groq 的模型", () => {
  assert.ok(providerMismatch({ ...base, provider: "gemini", backendModel: "groq/llama" }));
  assert.ok(providerMismatch({ ...base, provider: "gemini", backendModel: "gemini/flash" }));
});

test("供應商一致可以加", () => {
  assert.equal(providerMismatch({ ...base, provider: "groq", backendModel: "groq/llama" }), null);
});

test("找不到既有模型時擋下，新模型不得撞名", () => {
  assert.ok(providerMismatch({ ...base, provider: "groq", backendModel: "groq/llama", groupBackends: [] }));
  assert.ok(providerMismatch({ ...base, provider: "groq", backendModel: "groq/llama", newGroup: true }));
  assert.equal(
    providerMismatch({ ...base, provider: "groq", backendModel: "groq/llama", newGroup: true, groupBackends: [] }),
    null
  );
});
