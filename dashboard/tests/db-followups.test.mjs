// 讀不到資料時 API 與大屏的反應。資料庫用假的 pg，登入檢查與 next/server 用替身。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installHooks } from "./ts-hooks.mjs";

const fake = { failOn: null, rows: [], log: [] };
globalThis.__FakePool = class {
  on() {}
  async query(sql, params) {
    fake.log.push({ sql, params });
    if (fake.failOn?.test(sql)) throw new Error("模擬查詢失敗");
    const hit = fake.rows.find(([re]) => re.test(sql));
    const rows = hit ? hit[1] : !/GROUP BY/i.test(sql) && /(SUM|COUNT|MIN|MAX)\(/i.test(sql) ? [{}] : [];
    return { rows, rowCount: rows.length };
  }
};
installHooks({
  fakePg: true,
  stubs: {
    "next/server":
      "export class NextRequest {} export const NextResponse = { json: (body, init) => Response.json(body, init) };",
    "@/lib/auth-guard": "export async function requireSession() { return null; }",
  },
});
process.env.LITELLM_BASE_URL = "http://127.0.0.1:1";
console.warn = console.error = () => {};

const db = await import("../lib/db.ts");
const { isLoadFailed } = await import("../lib/load-state.ts");
const keys = await import("../lib/keys.ts");
const { getBigScreenData } = await import("../lib/bigscreen.ts");
const budgets = await import("../app/api/budgets/route.ts");
const budget = await import("../app/api/budgets/[id]/route.ts");
const charges = await import("../app/api/subscription-charges/route.ts");
const app = await import("../app/api/apps/[id]/route.ts");
const hardLimit = await import("../app/api/apps/[id]/hard-limit/route.ts");
const models = await import("../app/api/apps/[id]/models/route.ts");
const rotate = await import("../app/api/apps/[id]/rotate-key/route.ts");

beforeEach(() => Object.assign(fake, { failOn: null, rows: [], log: [] }));

const req = (method, body) => new Request("http://test.local", { method, body: JSON.stringify(body) });
const ctx = (id) => ({ params: Promise.resolve({ id }) });
const sent = (re) => fake.log.filter((q) => re.test(q.sql));

const SAVED = "已儲存，但暫時讀不到最新清單，請重新整理";
const listFails = /FROM costscale\.budgets b/;

test("新增預算：寫入成功、清單讀不到，要回已儲存", async () => {
  Object.assign(fake, { failOn: listFails, rows: [[/INSERT INTO costscale\.budgets/, [{ id: 7 }]]] });
  const res = await budgets.POST(req("POST", { scope: "global", monthlyLimit: 10 }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).warning, SAVED);
});

test("新增預算：寫入失敗仍回失敗", async () => {
  fake.failOn = /INSERT INTO costscale\.budgets/;
  assert.equal((await budgets.POST(req("POST", { scope: "global", monthlyLimit: 10 }))).status, 400);
});

test("修改預算：寫入成功、清單讀不到，要回已儲存", async () => {
  Object.assign(fake, { failOn: listFails, rows: [[/UPDATE costscale\.budgets/, [{}]]] });
  const res = await budget.PATCH(req("PATCH", { label: "a" }), ctx("7"));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).warning, SAVED);
});

test("修改預算：沒有這一筆（沒改到任何列）不可回已儲存", async () => {
  fake.failOn = listFails;
  assert.equal((await budget.PATCH(req("PATCH", { label: "a" }), ctx("7"))).status, 400);
});

const charge = (currency) =>
  charges.POST(req("POST", { subId: 1, chargedOn: "2026-01-05", fee: 10, currency }));
const inserted = () => sent(/INSERT INTO costscale\.subscription_charges/);
const insertRow = [/INSERT INTO costscale\.subscription_charges/, [{ id: 1 }]];

for (const [title, failOn] of [["匯率表", /FROM costscale\.fx_rates/], ["設定值", /FROM costscale\.settings/]]) {
  test(`補扣款：${title}讀不到時回錯誤且不寫入`, async () => {
    Object.assign(fake, { failOn, rows: [insertRow] });
    const res = await charge("USD");
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "暫時讀不到匯率，請稍後再試");
    assert.equal(inserted().length, 0);
  });
}

test("補扣款：匯率本來就沒有資料時，照舊用手動匯率寫入", async () => {
  fake.rows = [insertRow];
  assert.equal((await charge("USD")).status, 200);
  assert.equal(inserted()[0].params[5], "manual:manual");
});

test("補扣款：台幣不需要匯率，讀不到也照寫", async () => {
  Object.assign(fake, { failOn: /FROM costscale\.fx_rates/, rows: [insertRow] });
  assert.equal((await charge("TWD")).status, 200);
  assert.equal(inserted().length, 1);
});

const appCalls = [
  ["修改軟體", () => app.PATCH(req("PATCH", { name: "x" }), ctx("1"))],
  ["設定上限", () => hardLimit.PUT(req("PUT", { usd: 5 }), ctx("1"))],
  ["設定模型", () => models.PUT(req("PUT", { allowed: null }), ctx("1"))],
  ["重新簽發金鑰", () => rotate.POST(req("POST", {}), ctx("1"))],
];
for (const [title, call] of appCalls) {
  test(`${title}：讀不到回 503，真的沒有回 404`, async () => {
    fake.failOn = /FROM costscale\.apps/;
    const broken = await call();
    assert.equal(broken.status, 503);
    assert.match((await broken.json()).error, /^暫時讀不到資料/);
    fake.failOn = null;
    assert.equal((await call()).status, 404);
  });
}

test("金鑰池加上把數之後仍保留失敗標記", async () => {
  fake.failOn = /FROM costscale\.quota_pools/;
  assert.equal(isLoadFailed(keys.applyActualKeyCounts(await db.listQuotaPools(), null)), true);
  assert.equal(isLoadFailed(await keys.listQuotaPoolsLive()), true);
  fake.failOn = null;
  assert.equal(isLoadFailed(await keys.listQuotaPoolsLive()), false);
});

test("大屏：讀不到的項目要列出來並保留標記", async () => {
  fake.failOn = /FROM costscale\.|FROM "LiteLLM/;
  const data = await getBigScreenData();
  assert.equal(isLoadFailed(data.pools), true);
  assert.equal(isLoadFailed(data.savings), true);
  for (const text of ["免費額度讀不到", "軟體清單讀不到", "匯率讀不到", "預算告警讀不到", "訂閱省下多少讀不到"]) {
    assert.ok(data.problems.includes(text), text);
  }
});

test("大屏：查詢正常但沒資料時不報讀不到", async () => {
  fake.rows = [[/FROM costscale\.fx_rates/, [{ rate: "32", source: "s", day: new Date().toISOString().slice(0, 10) }]]];
  const data = await getBigScreenData();
  assert.equal(isLoadFailed(data.pools), false);
  assert.deepEqual(data.problems.filter((p) => !p.startsWith("金鑰盤點")), []);
});

test("別人安裝能從 .env 設定 VERTEX_GATEWAY_MOVED_DAY（預設空）", () => {
  const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8").split(/\r?\n/);
  assert.ok(read("docker-compose.yml").includes("      VERTEX_GATEWAY_MOVED_DAY: ${VERTEX_GATEWAY_MOVED_DAY:-}"));
  assert.ok(read(".env.example").includes("VERTEX_GATEWAY_MOVED_DAY="));
});
