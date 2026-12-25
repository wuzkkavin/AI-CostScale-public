import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDeployments, EMPTY_UPSTREAM_MODELS } from "../lib/upstream-models.ts";

const run = (deps) => checkDeployments(EMPTY_UPSTREAM_MODELS, null, deps);

test("兩個名稱打同一支後端要列兩列", () => {
  const out = run([
    { modelName: "a", backendModel: "gemini/x" },
    { modelName: "b", backendModel: "gemini/x" },
  ]);
  assert.deepEqual(out.map((c) => c.modelName), ["a", "b"]);
});

test("同名同後端重複只列一列", () => {
  const d = { modelName: "a", backendModel: "gemini/x" };
  assert.equal(run([d, { ...d }]).length, 1);
});
