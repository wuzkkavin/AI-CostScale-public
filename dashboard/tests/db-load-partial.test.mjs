// 用假的 pg：查詢成功但沒資料時不算失敗；只有部分來源失敗時算失敗。
// 另外驗 GCP_PROJECT 與 VERTEX_GATEWAY_MOVED_DAY 兩個環境變數。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

const fake = { failOn: null, rows: [], log: [] };
globalThis.__FakePool = class {
  on() {}
  async query(sql, params) {
    fake.log.push({ sql, params });
    if (fake.failOn?.test(sql)) throw new Error("模擬查詢失敗");
    const hit = fake.rows.find(([re]) => re.test(sql));
    // 沒有 GROUP BY 的彙總查詢，PostgreSQL 一定回一列
    const rows = hit ? hit[1] : !/GROUP BY/i.test(sql) && /(SUM|COUNT|MIN|MAX)\(/i.test(sql) ? [{}] : [];
    return { rows, rowCount: rows.length };
  }
  async connect() {
    return { query: this.query.bind(this), release() {} };
  }
};
installHooks({ fakePg: true });
delete process.env.GCP_PROJECT;
delete process.env.VERTEX_GATEWAY_MOVED_DAY;
console.warn = console.error = () => {};
const db = await import("../lib/db.ts");
const { isLoadFailed } = await import("../lib/load-state.ts");

const from = new Date("2026-01-01T00:00:00+08:00");
const to = new Date("2026-02-01T00:00:00+08:00");
const fxRow = [/FROM costscale\.fx_rates/, [{ rate: "32", source: "open.er-api", day: new Date().toISOString().slice(0, 10) }]];
const budgetRow = [
  /FROM costscale\.budgets b/,
  [{ id: 1, scope: "global", app_id: null, monthly_limit: 10, warn_pct: 70, critical_pct: 90, include_gcp: true }],
];

beforeEach(() => Object.assign(fake, { failOn: null, rows: [], log: [] }));

test("查詢成功但沒有資料：不算失敗", async () => {
  fake.rows = [fxRow];
  const calls = [
    ["getSettings"], ["getFxRate"], ["listApps"], ["getKeyModelSettings", ["k"]], ["listAppSubscriptions"],
    ["listAppLimits"], ["getUsageSummary", from, to], ["getSpendByProject", from, to, 32],
    ["getSpendTrend", from, to, 32], ["getUsageExportRows", from, to], ["getUnattributedUsage", from, to],
    ["getAppModelUsage"], ["getFeatureUsage", from, to],
    ["getRequestLog", from, to, { app: "all", tag: "", status: "all", page: 1 }],
    ["getBillingSummary", from, to], ["getGcpUsage", from, to], ["getVertexReconciliation", from, to],
    ["evaluateCreditPools"], ["listCreditPoolProjects"], ["listCreditSources"], ["listSubscriptions"], ["listSubscriptionCharges"],
    ["getUnitEconomics", 32], ["getSubscriptionSavings", from, to, 32], ["getOtelSummary", from, to],
    ["getCliUsageSummary", from, to], ["listSubUsage"], ["listQuotaPools"], ["getSubQuotaUsage"],
    ["listBudgets"], ["evaluateBudgets", from, to], ["listRecentAlerts"], ["listReminders"], ["evaluateSpikes"],
    ["getBoardData"],
  ];
  const bad = [];
  for (const [name, ...args] of calls) if (isLoadFailed(await db[name](...args))) bad.push(name);
  assert.deepEqual(bad, []);
});

test("匯率表是空的：退回手動值，但不算讀取失敗", async () => {
  const fx = await db.getFxRate();
  assert.equal(fx.source, "manual");
  assert.equal(isLoadFailed(fx), false);
});

// [函式, 參數, 讓哪一個查詢失敗, 需要的假資料]
const partial = [
  ["getFxRate", [], /FROM costscale\.settings/, [fxRow]],
  ["getFeatureUsage", [from, to], /FROM costscale\.fx_rates/, []],
  ["getUsageExportRows", [from, to], /FROM costscale\.gcp_usage/, []],
  ["getUsageExportRows", [from, to], /WITH keymap/, []],
  ["listReminders", [], /billing_cycle = 'yearly'/, []],
  ["listSubUsage", [], /sub_usage_history/, []],
  ["evaluateSpikes", [], /FROM costscale\.settings/, []],
  ["getSubscriptionSavings", [from, to, 32], /FROM costscale\.settings/, []],
  ["evaluateBudgets", [from, to], /FROM costscale\.gcp_usage/, [budgetRow]],
  ["evaluateBudgets", [from, to], /custom_llm_provider = 'vertex_ai'/, [budgetRow]],
  ["evaluateBudgets", [from, to], /FROM costscale\.apps/, [budgetRow]],
  ["evaluateBudgets", [from, to], /GROUPING SETS/, [budgetRow]],
  ["evaluateBudgets", [from, to], /FROM costscale\.budgets b/, []],
];

for (const [name, args, failOn, rows] of partial) {
  test(`${name}：${failOn.source} 失敗時整個結果算失敗`, async () => {
    Object.assign(fake, { failOn, rows });
    assert.equal(isLoadFailed(await db[name](...args)), true);
  });
}

test("沒有任何預算時，別的來源失敗不算失敗（清單本來就是空的）", async () => {
  fake.failOn = /FROM costscale\.gcp_usage/;
  assert.equal(isLoadFailed(await db.evaluateBudgets(from, to)), false);
});

const vertexParams = () =>
  fake.log.filter((q) => /custom_llm_provider = 'vertex_ai'/.test(q.sql)).map((q) => q.params.at(-1));

test("GCP_PROJECT：有設用它比對，沒設傳 null（LIKE NULL 不符合任何列）", async () => {
  for (const [value, expected] of [
    [undefined, null],
    ["", null],
    ["  ", null],
    ["my-project", "%/projects/my-project/%"],
  ]) {
    if (value === undefined) delete process.env.GCP_PROJECT;
    else process.env.GCP_PROJECT = value;
    const tag = encodeURIComponent(String(value));
    const billing = await import(`../lib/db/billing.ts?${tag}`);
    assert.equal(billing.MONITORED_VERTEX_API_BASE, expected, String(value));
  }
  delete process.env.GCP_PROJECT;
  await db.evaluateBudgets(from, to);
  assert.deepEqual(vertexParams(), [null]);
});

test("VERTEX_GATEWAY_MOVED_DAY：沒設一律含經閘道，有設從那天起不含", async () => {
  const day = (d) => ({ day: d, model: "m", calls: 1, input_tokens: 1, output_tokens: 1, total_tokens: 2, spend_usd: 1 });
  fake.rows = [[/FROM costscale\.gcp_usage/, [day("2026-10-07"), day("2026-10-08")]]];
  const labels = async () => (await db.getUsageExportRows(from, to)).map((r) => r.app.includes("不含閘道"));
  for (const [value, expected] of [
    [undefined, [false, false]],
    ["亂填", [false, false]],
    ["2026-10-08", [false, true]],
  ]) {
    if (value === undefined) delete process.env.VERTEX_GATEWAY_MOVED_DAY;
    else process.env.VERTEX_GATEWAY_MOVED_DAY = value;
    assert.deepEqual(await labels(), expected, String(value));
  }
  delete process.env.VERTEX_GATEWAY_MOVED_DAY;
});
