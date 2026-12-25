import { test } from "node:test";
import assert from "node:assert/strict";
import { bridgeState } from "../lib/channels-bridge.ts";

test("連得上就是通，不管有沒有設定", () => {
  assert.equal(bridgeState({ reachable: true, configured: true }), "up");
  assert.equal(bridgeState({ reachable: true, configured: false }), "up");
});

test("有設定橋接但連不上：不通", () => {
  assert.equal(bridgeState({ reachable: false, configured: true }), "down");
});

test("沒設定橋接又連不上：未啟用", () => {
  assert.equal(bridgeState({ reachable: false, configured: false }), "off");
});

test("閘道帶著 sub- 模型但沒設定橋接：仍是未啟用", () => {
  // 隨附的閘道設定檔本來就列了 sub- 模型，不能拿它當「有裝橋接」的證據。
  const input = { reachable: false, configured: false, gatewayOk: true, hasBridgeModels: true };
  assert.equal(bridgeState(input), "off");
});
