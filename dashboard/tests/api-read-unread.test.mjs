// 只讀的 API：讀不到時不可回 200 又看起來像正常資料。另外鎖住兩個寫入函式的回傳欄位。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset, req, ctx, queries } from "./fake-api.mjs";

const load = (p) => import(`../app/api/${p}/route.ts`);
const hub = await load("hub/spend");
const usageExport = await load("usage/export");
const creditPools = await load("credit-pools");
const budgets = await load("budgets");
const quotaPool = await load("quota-pools/[id]");
const db = await import("../lib/db.ts");

beforeEach(() => reset());

const FORM = { appId: 2, note: "備註", reviewAt: "2026-12-30", boardProjectName: "", billingClientIds: "a, b" };
const SAVED_APP = [/FROM costscale\.apps a\s+LEFT JOIN/, [{ id: 2, name: "beta", vkey_id: "tok", subs: [] }]];
/** 軟體頁編輯資料後怎麼判斷：非 2xx 顯示 error；2xx 但清單裡沒有這個軟體，也當成沒存進去。 */
const saveApp = async (patch, body = FORM) => {
  reset({ rows: [SAVED_APP], ...patch });
  const res = await (await load("app-subscriptions")).POST(req("POST", "/api/app-subscriptions", { body }));
  const data = await res.json();
  return { status: res.status, data, pageSaysSaved: res.ok && !!data.apps?.some((a) => a.id === 2) };
};

test("編輯軟體資料：存得進去回 200，形狀不變", async () => {
  const r = await saveApp({});
  assert.deepEqual([r.status, Object.keys(r.data), r.pageSaysSaved], [200, ["apps"], true]);
});

test("編輯軟體資料：資料庫寫不進去回 503 與白話原因，畫面不可說已儲存", async () => {
  const r = await saveApp({ failOn: /UPDATE costscale\.apps/ });
  assert.deepEqual([r.status, r.pageSaysSaved], [503, false]);
  assert.match(r.data.error, /沒有存進去.*請稍後再按一次/);
  // 同一次還要改訂閱額度時，前面沒存成功就不往下做
  const both = await saveApp({ failOn: /UPDATE costscale\.apps/ }, { ...FORM, subs: ["sub-claude"] });
  assert.deepEqual([both.status, queries(/app_subscriptions \(|DELETE/).length, fake.calls.length], [503, 0, 0]);
});

test("編輯軟體資料：已經存好、只是讀不回清單，畫面不可說沒存進去", async () => {
  const r = await saveApp({ failOn: /LEFT JOIN costscale\.app_subscriptions/ });
  assert.deepEqual([r.status, r.data.unread, r.pageSaysSaved], [200, true, true]);
});

test("到期提醒：軟體的複查日只看使用中的，已封存的不提醒", async () => {
  await db.listReminders();
  const [q] = queries(/FROM costscale\.apps/);
  assert.match(q.sql, /WHERE status = 'active'\s+AND review_at IS NOT NULL/);
});

for (const [path, failOn, field] of [
  ["usage/summary", /GROUPING SETS/, "summary"],
  ["app-subscriptions", /FROM costscale\.apps/, "apps"],
  ["apps", /FROM costscale\.apps/, "apps"],
  ["spike-settings", /spike_alerts sa/, "rows"],
  ["spike-settings", /FROM costscale\.settings/, "rows"],
  ["subscriptions", /FROM costscale\.subscriptions/, "subscriptions"],
  ["quota-pools", /FROM costscale\.quota_pools/, "pools"],
  ["settings", /FROM costscale\.settings/, "settings"],
]) {
  test(`GET ${path}：讀得到時回 200，${failOn.source} 讀不到時回 503，不可回空資料`, async () => {
    const { GET } = await load(path);
    const ok = await GET(req("GET", `/api/${path}`));
    assert.equal(ok.status, 200);
    assert.ok(field in (await ok.json()));
    reset({ failOn });
    const res = await GET(req("GET", `/api/${path}`));
    assert.equal(res.status, 503);
    assert.deepEqual(Object.keys(await res.json()), ["error"]);
  });
}

test("GET upstream-keys：佇列資料夾讀不到時回 503，不把主機路徑交給畫面", async () => {
  // 路徑的上一層是檔案，不可能建得出資料夾
  process.env.UPSTREAM_KEY_SPOOL = `${import.meta.filename}/spool`;
  const { GET } = await import("../app/api/upstream-keys/route.ts?spool");
  const res = await GET();
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "暫時讀不到資料，請稍後再試" });
});

const getHub = () => hub.GET(req("GET", "/api/hub/spend", { token: "test-hub-token" }));
const hubRows = [
  [/FROM costscale\.fx_rates/, [{ rate: "32", source: "open.er-api", day: new Date().toISOString().slice(0, 10) }]],
  [/board_project_name, billing_client_ids/, [{ name: "a", vkey_id: "k", retired_vkey_ids: [], board_project_name: "p", billing_client_ids: null }]],
  [/"api_key" k/, [{ k: "k", s: 2, t: 10 }]],
];
const HUB_KEYS = ["month", "fx", "caution", "projects", "unmapped"];

test("看板花費：讀得到時形狀與原本完全相同", async () => {
  reset({ rows: hubRows });
  const body = await (await getHub()).json();
  assert.deepEqual(Object.keys(body), HUB_KEYS);
  assert.deepEqual([body.fx.stale, body.projects[0].gatewayTwd], [false, 64]);
});

test("看板花費：花費讀不到時回 503，不可回空清單", async () => {
  for (const failOn of [/"api_key" k/, /FROM costscale\.billing_daily/, /board_project_name, billing_client_ids/]) {
    reset({ rows: hubRows, failOn });
    const res = await getHub();
    assert.equal(res.status, 503);
    assert.equal((await res.json()).projects, undefined);
  }
});

test("看板花費：只有匯率讀不到時照給花費，原有欄位都在，並標明匯率不可靠", async () => {
  for (const failOn of [/FROM costscale\.fx_rates/, /FROM costscale\.settings/]) {
    reset({ rows: hubRows, failOn });
    const res = await getHub();
    assert.equal(res.status, 200);
    const body = await res.json();
    for (const k of HUB_KEYS) assert.ok(k in body, k);
    assert.equal(body.fx.stale, true);
    assert.deepEqual(body.unread, ["匯率"]);
    assert.equal(body.projects[0].gatewayUsd, 2);
  }
});

test("匯出 CSV：任一來源讀不到都不給檔", async () => {
  for (const failOn of [/WITH keymap/, /FROM costscale\.gcp_usage/]) {
    reset({ failOn });
    const res = await usageExport.GET(req("GET", "/api/usage/export"));
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("content-disposition"), null);
    assert.match((await res.json()).error, /沒有匯出/);
  }
});

test("匯出 CSV：讀得到但沒有資料，照常給只有標題的檔", async () => {
  const res = await usageExport.GET(req("GET", "/api/usage/export"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /costscale-usage-.*\.csv/);
});

test("贈金：讀不到回 503，真的沒有回空清單", async () => {
  fake.failOn = /FROM costscale\.credit_pools/;
  assert.equal((await creditPools.GET()).status, 503);
  reset({ rows: [[/FROM costscale\.credit_pools/, []]] });
  assert.deepEqual(await (await creditPools.GET()).json(), { pools: [] });
});

test("預算：清單或花費讀不到回 503，真的沒有回空清單", async () => {
  const budget = { id: 1, scope: "global", monthly_limit: 10, warn_pct: 70, critical_pct: 90, include_gcp: true, enabled: true };
  const get = (q) => budgets.GET(req("GET", `/api/budgets${q}`));
  const rows = [[/FROM costscale\.budgets b/, [budget]]];
  for (const [query, failOn] of [
    ["", /FROM costscale\.budgets b/],
    ["?evaluate=1", /FROM costscale\.budgets b/],
    ["?evaluate=1", /GROUPING SETS/],
    ["?evaluate=1", /FROM costscale\.gcp_usage/],
  ]) {
    reset({ rows, failOn });
    assert.equal((await get(query)).status, 503, `${query} ${failOn}`);
  }
  reset();
  for (const q of ["", "?evaluate=1"]) assert.deepEqual(await (await get(q)).json(), { budgets: [] });
  reset({ rows });
  const [row] = (await (await get("?evaluate=1")).json()).budgets;
  assert.ok(!("unread" in row) && !("uncertain" in row), "讀得到時不多欄位");
});

// pg 對 BIGINT 回字串；型別與 GET /api/quota-pools 都是數字，所以寫入後回的也要是數字。
test("改免費額度：回傳的每日 token 上限是數字，和清單一致", async () => {
  const row = (sql) => ({ id: 1, limit_tpd: /limit_tpd::float8/.test(sql) ? 500000 : "500000" });
  fake.rows = [[/UPDATE costscale\.quota_pools/, () => [row(fake.log.at(-1).sql)]]];
  const res = await quotaPool.PATCH(req("PATCH", "/x", { body: { limitTpd: 500000 } }), ctx(1));
  assert.strictEqual((await res.json()).pool.limit_tpd, 500000);
});

// 重新簽發的回應只帶 AppRow 宣告的欄位。畫面只用 key 與 warning。
test("換金鑰寫入後只回宣告過的欄位", async () => {
  await db.retireAppVkey(1, "名稱", "old", "new", "2026-12-23T00:00:00.000Z", { app: "", key: null });
  const [{ sql }] = queries(/UPDATE costscale\.apps/);
  const returning = sql.slice(sql.indexOf("RETURNING") + 9).replace(/COALESCE\(.*?\) AS /, "");
  assert.deepEqual(
    returning.split(",").map((s) => s.trim()),
    ["id", "name", "description", "vkey_id", "status", "created_at", "retired_vkey_ids"]
  );
});
