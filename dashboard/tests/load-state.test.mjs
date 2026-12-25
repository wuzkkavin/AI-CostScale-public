import { test } from "node:test";
import assert from "node:assert/strict";
import { markLoadFailed, isLoadFailed, anyLoadFailed } from "../lib/load-state.ts";

test("登記後原樣回傳同一個物件，內容不變", () => {
  const list = [];
  assert.equal(markLoadFailed(list), list);
  assert.deepEqual(list, []);
  assert.deepEqual(Object.keys(markLoadFailed({})), []);
  assert.equal(isLoadFailed(list), true);
});

test("沒登記的值、複製出來的值都不算失敗", () => {
  const list = markLoadFailed([1]);
  assert.equal(isLoadFailed([]), false);
  assert.equal(isLoadFailed([...list]), false);
  assert.equal(isLoadFailed(list.map((x) => x)), false);
});

test("null、數字、字串、布林無法登記，原樣回傳", () => {
  for (const v of [null, undefined, 0, "", false]) {
    assert.equal(markLoadFailed(v), v);
    assert.equal(isLoadFailed(v), false);
  }
});

test("anyLoadFailed：任一個失敗就為真", () => {
  const bad = markLoadFailed({});
  assert.equal(anyLoadFailed([], {}, bad), true);
  assert.equal(anyLoadFailed([], {}, null), false);
  assert.equal(anyLoadFailed(), false);
});
