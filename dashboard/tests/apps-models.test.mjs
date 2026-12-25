import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedForRequest, initialModelPick, modelEditBlockReason } from "../lib/apps-models.ts";

const setting = { allowed: ["a"], defaultModel: null };

test("原本沒有限制時預設全勾", () => {
  const pick = initialModelPick([], ["a", "b"], "b");
  assert.deepEqual(pick.selected, ["a", "b"]);
  assert.equal(pick.defaultModel, "b");
  assert.deepEqual(pick.unmatched, []);
});

test("有限制且有交集時只勾交集", () => {
  const pick = initialModelPick(["a", "gone"], ["a", "b"], "a");
  assert.deepEqual(pick.selected, ["a"]);
  assert.equal(pick.defaultModel, "a");
  assert.deepEqual(pick.unmatched, []);
});

test("有限制但交集為空時全不勾，並列出對不上的名稱", () => {
  const pick = initialModelPick(["openrouter-*", "gone"], ["a", "b"], null);
  assert.deepEqual(pick.selected, []);
  assert.deepEqual(pick.unmatched, ["openrouter-*", "gone"]);
});

test("金鑰有限制、但限制的都是畫面上不列的項目（例如只開訂閱通道）時全不勾", () => {
  const pick = initialModelPick([], ["a", "b"], null, true);
  assert.deepEqual(pick.selected, []);
});

test("沒有傳「是否有限制」時，以允許清單是否為空判斷", () => {
  assert.deepEqual(initialModelPick([], ["a", "b"], null).selected, ["a", "b"]);
  assert.deepEqual(initialModelPick(["a"], ["a", "b"], null, true).selected, ["a"]);
});

test("閘道清單為空時全不勾", () => {
  assert.deepEqual(initialModelPick([], [], "a").selected, []);
  assert.deepEqual(initialModelPick(["a"], [], "a").selected, []);
});

test("預設模型不在勾選清單內就清空", () => {
  assert.equal(initialModelPick(["a"], ["a", "b"], "b").defaultModel, "");
  assert.equal(initialModelPick(["gone"], ["a"], "a").defaultModel, "");
  assert.equal(initialModelPick([], ["a"], "gone").defaultModel, "");
});

test("閘道清單為空時不得判成全部", () => {
  assert.notEqual(allowedForRequest([], []), null);
});

test("全部勾選才送 null", () => {
  assert.equal(allowedForRequest(["b", "a"], ["a", "b"]), null);
  assert.deepEqual(allowedForRequest(["a"], ["a", "b"]), ["a"]);
});

test("原本有限制的金鑰就算勾滿，也送明確清單，不送 null", () => {
  // null 會讓伺服器用「儲存當下」的清單展開，開頁之後閘道才新增的模型會被一併放行。
  assert.deepEqual(allowedForRequest(["a", "b"], ["a", "b"], true), ["a", "b"]);
  assert.equal(allowedForRequest(["a", "b"], ["a", "b"], false), null);
});

test("數量相同但內容不同不算全部", () => {
  assert.deepEqual(allowedForRequest(["a", "x"], ["a", "b"]), ["a", "x"]);
});

test("清單為空或金鑰設定讀不到時擋下", () => {
  assert.match(modelEditBlockReason([], setting), /讀不到閘道的模型清單/);
  assert.match(modelEditBlockReason(["a"], undefined), /讀不到/);
  assert.equal(modelEditBlockReason(["a"], setting), null);
});
