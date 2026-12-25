// 訂閱划不划算：合計含全部月費，算不出用量的要列出來，不可以靜靜漏掉。
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";
installHooks();
const { compareSubscriptions, savedOf, timesText, NO_USAGE_YET } = await import("../lib/subs-value.ts");

const row = (provider, apiTwd, feeTwd, noDataReason = null) => ({ provider, apiTwd, feeTwd, noDataReason });
const NO_TOKEN = "這個訂閱沒有 token 遙測，換算不出 API 等值";
const GOOGLE = row("Google One", 0, 650.4, "特定原因");
const ACTIVE = [{ service: "Claude", monthlyTwd: 3410.4 }, { service: "ChatGPT", monthlyTwd: 700.35 }, { service: "Google One", monthlyTwd: 650.4 }];

test("都算得出：合計等於各列顯示的整數相加", () => {
  const rows = [row("Claude Code", 156.4, 3410.4), row("Codex", 34.4, 700.35)];
  const v = compareSubscriptions(rows, ACTIVE.slice(0, 2));
  assert.deepEqual([v.api, v.fee, v.saved, v.unknown.length, v.verdict], [190, 4110, -3920, 0, "over"]);
  assert.equal(v.saved, rows.reduce((n, r) => n + savedOf(r), 0));
});

test("部分算不出：月費照樣算進合計，並列出是哪幾個", () => {
  const v = compareSubscriptions([row("Claude Code", 15623.4, 3410.4), row("別的", 0, 300.4, NO_TOKEN), GOOGLE], ACTIVE);
  assert.deepEqual([v.api, v.unknownFee, v.fee, v.saved, v.savedMeasured, v.verdict], [15623, 1650, 5060, 10563, 12213, "save"]);
  assert.deepEqual(v.unknown.map((u) => [u.name, u.reason]), [["ChatGPT", NO_USAGE_YET], ["別的", NO_USAGE_YET], ["Google One", "特定原因"]]);
});

test("扣掉算不出的月費後結論相反：要標成 flip，兩個數字都給", () => {
  const v = compareSubscriptions([row("Claude Code", 4000, 3410.4), GOOGLE], ACTIVE.filter((s) => s.service !== "ChatGPT"));
  assert.deepEqual([v.saved, v.savedMeasured, v.verdict], [-60, 590, "flip"]);
  // 剛好打平不算相反
  assert.equal(compareSubscriptions([row("Claude Code", 3410, 3410), GOOGLE], []).verdict, "over");
});

test("全部算不出：不下結論，登記了但沒用量的也要列出來", () => {
  const v = compareSubscriptions([GOOGLE], ACTIVE);
  assert.deepEqual([v.measured.length, v.unknown.map((u) => u.name), v.unknownFee, v.verdict], [0, ["Claude", "ChatGPT", "Google One"], 4760, "unknown"]);
});

test("沒有訂閱：empty", () => {
  const v = compareSubscriptions([], []);
  assert.deepEqual([v.measured, v.unknown, v.noFee, v.fee, v.verdict], [[], [], [], 0, "empty"]);
});

test("有用量但沒有月費：不算成省下", () => {
  const v = compareSubscriptions([row("Claude Code", 5000, 0)], []);
  assert.deepEqual([v.saved, v.noFee, v.verdict], [0, ["Claude Code"], "unknown"]);
  const mixed = compareSubscriptions([row("Claude Code", 5000, 0), row("Codex", 800, 700)], []);
  assert.deepEqual([mixed.api, mixed.saved, mixed.noFee, mixed.verdict], [800, 100, ["Claude Code"], "save"]);
});

test("都有登記也有用量、再加一個 Google One：合計和改版前一樣，只差四捨五入", () => {
  const rows = [row("Claude Code", 15623.4, 3410.4), row("Codex", 156.4, 700.35), GOOGLE];
  const old = (f) => rows.reduce((n, r) => n + f(r), 0); // 改版前總覽的算法：小數直接加總
  const v = compareSubscriptions(rows, ACTIVE);
  for (const [now, before] of [[v.api, old((r) => r.apiTwd)], [v.fee, old((r) => r.feeTwd)], [v.saved, old((r) => r.apiTwd - r.feeTwd)]]) {
    assert.ok(Math.abs(now - before) <= rows.length, `${now} 與 ${before}`);
  }
});

test("月費的幾倍：太小時寫不到 0.1 倍，不寫 0.0 倍", () => {
  const t = (apiTwd) => timesText({ apiTwd, feeTwd: 1000 });
  assert.deepEqual([t(0), t(45), t(99), t(100), t(4580)], ["不到月費的 0.1 倍", "不到月費的 0.1 倍", "不到月費的 0.1 倍", "月費的 0.1 倍", "月費的 4.6 倍"]);
});
