// 查詢真的失敗時（資料庫接了就斷線）：回傳形狀不變，而且能登記的都 isLoadFailed。
// node --test 每個測試檔各開一個程序，這裡改的環境變數不影響別的測試。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { installHooks } from "./ts-hooks.mjs";

// unref：收尾中途出錯、沒關到這個伺服器時，程序仍會結束並回報失敗，不會一直卡著（2026-12-23 發生過）。
const server = net.createServer((socket) => socket.destroy()).unref();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.DATABASE_URL = `postgresql://nobody:nothing@127.0.0.1:${server.address().port}/none`;
installHooks();
console.warn = console.error = () => {};
const db = await import("../lib/db.ts");
const { isLoadFailed } = await import("../lib/load-state.ts");
after(async () => {
  await db.getPool().end();
  await db.getLockPool().end();
  server.close();
});

const from = new Date("2026-01-01T00:00:00+08:00");
const to = new Date("2026-02-01T00:00:00+08:00");
const filters = { app: "all", tag: "", status: "all", page: 1 };

// 讀取函式：[名稱, 參數, 失敗時應有的形狀（只比列出的欄位）]
const markable = [
  ["getSettings", [], {}],
  ["getFxRate", [], { source: "manual", day: null, stale: true, markupPct: 0 }],
  ["listApps", [], []],
  ["getKeyModelSettings", [["k"]], {}],
  ["listAppSubscriptions", [], []],
  ["listAppLimits", [], []],
  ["listAppKeyStates", [], []],
  ["findAppById", [1], { app: null, failed: true }],
  ["findGatewayKeys", [{ token: "k" }], { keys: [], failed: true }],
  ["findAppForLimit", [1], { app: null, failed: true }],
  ["getUsageSummary", [from, to], { available: false, totalSpend: 0, byModel: [], byApiKey: [], daily: [] }],
  ["getSpendByProject", [from, to, 32], []],
  ["getSpendTrend", [from, to, 32], { currentTwd: 0, deltaPct: null, compareLabel: "" }],
  ["getUsageExportRows", [from, to], []],
  ["getUnattributedUsage", [from, to], { totalCalls: 0, retired: [] }],
  ["getAppModelUsage", [], { days: 30, rows: [] }],
  ["getFeatureUsage", [from, to], { rows: [] }],
  ["getRequestLog", [from, to, filters], { rows: [], total: 0, page: 1, tagOptions: [], appOptions: [] }],
  ["getBillingSummary", [from, to], { available: false, totalNet: 0, byClient: [], states: [] }],
  ["getGcpUsage", [from, to], { rows: [], totalTokens: 0, lastFetched: null }],
  ["getVertexReconciliation", [from, to], { empty: true, windowFrom: "", direct: [] }],
  ["evaluateCreditPools", [], []],
  ["listCreditPoolProjects", [], {}],
  ["listCreditSources", [], []],
  ["listSubscriptions", [], []],
  ["listSubscriptionCharges", [], []],
  ["getUnitEconomics", [32], { windowFrom: null, rows: [] }],
  ["getSubscriptionSavings", [from, to, 32], []],
  ["getOtelSummary", [from, to], { rows: [], sources: [], totalTokens: 0 }],
  ["getCliUsageSummary", [from, to], { bySource: [], recent: [], totalTokens: 0 }],
  ["getSubscriptionCalls", [from, to], []],
  ["getCliGatewayOverlap", [from, to], { bySource: {} }],
  ["listSubUsage", [], []],
  ["listQuotaPools", [], []],
  ["getSubQuotaUsage", [], { rows: [] }],
  ["listBudgets", [], []],
  ["evaluateBudgets", [from, to], []],
  ["listRecentAlerts", [], []],
  ["listReminders", [], []],
  ["evaluateSpikes", [], { rows: [], multiplier: 3, minUsd: 0.5 }],
  ["getBoardData", [], { projects: [], githubSyncedAt: null, githubRepoCount: 0 }],
];

// 回傳 null 或數字，登記不上
const plain = [
  ["getMarkupPct", [], 0],
  ["getKeyBudgetResetAt", ["k"], null],
  ["spendOfKeysSince", [["k"], from], null],
  ["countRecentCalls", [["m"]], null],
  ["countCallsByModelGroup", [7], null],
  ["readKeyFacts", [db.getPool(), ["k"]], null],
  ["readDbTime", [], null],
];

// 寫入類與純函式，不在這裡檢查
const others = [
  "getPool", "getLockPool", "updateSetting", "createApp", "patchApp", "retireAppVkey", "undoRetireAppVkey", "withKeyNameLock",
  "KeyLockBusyError", "findAppLiveKeys", "readKeySettings", "setAppSubscriptions", "patchAppMeta",
  "markAclSynced", "setAppHardLimitUsd", "sanitizeRequestFilters", "calibrateCreditPool", "setCreditPoolWarn",
  "setCreditPoolEnabled", "addCreditGrant", "claimCreditPoolAlert", "markCreditPoolAlerted", "setChargeActual", "addManualCharge",
  "deleteManualCharge", "createSubscription", "patchSubscription", "deleteSubscription", "payableFee",
  "monthlyTwdOf", "insertOtelUsage", "upsertCliSessions", "combineAllSourceTokens", "patchQuotaPool",
  "recommendSubQuota", "createBudget", "patchBudget", "deleteBudget", "recordAlert", "markAlertEmailed",
  "recordSpike", "markSpikeEmailed", "createCreditPool", "createQuotaPool",
];

const pick = (actual, expected) =>
  Array.isArray(expected) ? actual : Object.fromEntries(Object.keys(expected).map((k) => [k, actual[k]]));

test("lib/db 匯出的函式都有分類（新增讀取函式要加進清單）", () => {
  const listed = [...markable, ...plain].map(([n]) => n).concat(others).sort();
  const exported = Object.keys(db).filter((k) => typeof db[k] === "function").sort();
  assert.deepEqual(listed, exported);
});

test("讀取失敗：形狀不變且 isLoadFailed", async () => {
  const bad = [];
  await Promise.all(
    markable.map(async ([name, args, shape]) => {
      const result = await db[name](...args);
      assert.deepEqual(pick(result, shape), shape, name);
      if (!isLoadFailed(result)) bad.push(name);
    })
  );
  assert.deepEqual(bad, []);
});

test("讀取失敗：null 與數字的函式維持原回傳值", async () => {
  await Promise.all(plain.map(async ([name, args, value]) => assert.equal(await db[name](...args), value, name)));
});

test("每次失敗都回新的物件", async () => {
  for (const name of ["getUsageSummary", "getUnattributedUsage", "getBillingSummary", "getCliUsageSummary", "getVertexReconciliation"]) {
    const [a, b] = await Promise.all([db[name](from, to), db[name](from, to)]);
    assert.notEqual(a, b, name);
  }
});

test("合併 token：CLI 用量讀不到時結果也算失敗", async () => {
  const cli = await db.getCliUsageSummary(from, to);
  const overlap = await db.getCliGatewayOverlap(from, to);
  const fine = { bySource: [], recent: [], totalTokens: 0 };
  assert.equal(isLoadFailed(db.combineAllSourceTokens(5, cli, { bySource: {} })), true);
  assert.equal(isLoadFailed(db.combineAllSourceTokens(5, fine, overlap)), true);
  assert.equal(isLoadFailed(db.combineAllSourceTokens(5, fine, { bySource: {} })), false);
});
