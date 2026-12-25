// 占住名稱的金鑰可不可以自動刪除：每一個條件各自拿掉，都要有測試失敗。
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeKey, judgeKeys } from "../lib/abandoned-key.ts";

const NOW = Date.parse("2026-12-23T00:00:00Z");
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();
const meta = (over = {}) => ({ costscale_issue_id: "id", costscale_issued_at: ago(600), ...over });
const key = (over = {}) => ({ token: "t", metadata: meta(), spend: 0, active: false, hasLogs: false, owned: false, dbNow: NOW, ...over });

for (const [title, facts, verdict] of [
  ["逾時留下、從沒用過", {}, "clear"],
  ["帶著花費起點、沒有多花", { spend: 12.5, metadata: meta({ costscale_seed_spend: 12.5 }) }, "clear"],
  ["帶著花費起點、月初歸零了", { spend: 0, metadata: meta({ costscale_seed_spend: 12.5 }) }, "clear"],
  ["換金鑰時發的，舊金鑰是 null", { spend: 3, metadata: meta({ rotatedFrom: null, costscale_seed_spend: 3 }) }, "clear"],
  // 1. 要有我們的識別碼
  ["沒有識別碼", { metadata: { costscale_issued_at: ago(600) } }, "kept"],
  ["識別碼不是字串", { metadata: meta({ costscale_issue_id: 5 }) }, "kept"],
  ["識別碼是空的", { metadata: meta({ costscale_issue_id: "" }) }, "kept"],
  // 2. 沒有軟體指著它
  ["有軟體指著它", { owned: true }, "kept"],
  // 3. 閘道沒記過使用時間
  ["閘道記過使用時間", { active: true }, "unproven"],
  // 4. 沒有請求紀錄
  ["有請求紀錄", { hasLogs: true }, "unproven"],
  // 5. 沒有自己的花費
  ["有花費，沒有帶起點", { spend: 0.01 }, "unproven"],
  ["花費比起點多", { spend: 12.51, metadata: meta({ costscale_seed_spend: 12.5 }) }, "unproven"],
  ["花費比起點少，但不是 0", { spend: 1, metadata: meta({ costscale_seed_spend: 12.5 }) }, "unproven"],
  ["花費是 NaN", { spend: NaN }, "unproven"],
  // 6. 滿兩分鐘，只看資料庫的時間
  ["差一秒滿兩分鐘", { metadata: meta({ costscale_issued_at: ago(119) }) }, "recent"],
  ["剛滿兩分鐘", { metadata: meta({ costscale_issued_at: ago(120) }) }, "clear"],
  ["時間在未來", { metadata: meta({ costscale_issued_at: ago(-600) }) }, "recent"],
  ["舊版發的，沒有簽發時間", { metadata: { costscale_issue_id: "id" } }, "unproven"],
  ["簽發時間看不懂", { metadata: meta({ costscale_issued_at: "昨天" }) }, "unproven"],
]) {
  test(`${title}：${verdict}`, () => assert.equal(judgeKey(key(facts)), verdict));
}

test("同名有好幾把：全部可以刪才刪，讀不到其中一把就不刪", () => {
  const a = key({ token: "a" });
  const b = key({ token: "b" });
  const recent = key({ token: "b", metadata: meta({ costscale_issued_at: ago(5) }) });
  assert.equal(judgeKeys(["a", "b"], [a, b]), "clear");
  assert.equal(judgeKeys(["a", "b"], [a]), "kept");
  assert.equal(judgeKeys(["a", "b"], [a, recent]), "recent");
  assert.equal(judgeKeys(["a", "b"], [{ ...a, hasLogs: true }, recent]), "unproven");
  assert.equal(judgeKeys(["a", "b"], [{ ...a, hasLogs: true }, { ...b, owned: true }]), "kept");
});
