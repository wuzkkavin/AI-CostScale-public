// 待處理事項：六條舊橫幅的觸發條件、排序、「知道了」的規則、讀取失敗。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

installHooks();
const { buildTodos, parseStored, shouldShow, withDismissed } = await import("../lib/todo.ts");
const { buildSecurityWarnings } = await import("../lib/security-warnings.ts");

const base = {
  keyGaps: [],
  check: { kind: "running", at: "2026-12-23T01:00:00.000Z" },
  period: "2026-11-30T16:00:00.000Z",
  today: "2026-12-23",
  security: [],
  budgets: [],
  spikes: { day: "2026-12-23", rows: [] },
  reminders: [],
  credits: [],
  models: [],
  modelCalls: {},
};
const budget = (over) => ({
  id: 1, label: null, scope: "global", app_name: null, enabled: true, level: "warn", pct: 85, spend: 8.5, monthly_limit: 10, ...over,
});
const credit = (over) => ({
  id: 7, label: "主帳號", enabled: true, level: "low", estimateTwd: 40, warnBelowTwd: 50, dataThrough: "2026-12-21",
  anchorDay: "2026-12-01", grantsTwd: 0, ...over,
});
const model = (over) => ({
  modelName: "gemini-old", backendModel: "vertex_ai/gemini-old", expires: "2026-12-26", expiresFrom: "openrouter", days: 3, ...over,
});

test("金鑰設定不一致：說哪個軟體、怎麼修；沒有不一致的不列", () => {
  const [item, ...rest] = buildTodos({
    ...base,
    keyGaps: [{ appId: 3, name: "客服", gaps: ["limit", "open"] }, { appId: 4, name: "報表", gaps: [] }],
  });
  assert.equal(rest.length, 0);
  assert.match(item.text, /「客服」.*上限.*全部能用/);
  assert.equal(item.howto.steps.length, 3);
  assert.equal(item.action.href, "/apps");
});

test("自動檢查停了才提醒；沒啟用、讀不到、還沒跑過都不在這裡吵", () => {
  for (const kind of ["off", "unknown", "never"]) assert.deepEqual(buildTodos({ ...base, check: { kind } }), []);
  const [item] = buildTodos({ ...base, check: { kind: "stopped", at: "2026-12-22T01:00:00.000Z" } });
  assert.match(item.text, /2026.*09:00.*不會寄信/);
});

test("沒有任何事項時是空清單", () => {
  assert.deepEqual(buildTodos(base), []);
});

test("正常、停用、沒有暴增的都不列入", () => {
  const items = buildTodos({
    ...base,
    budgets: [budget({ level: "ok" }), budget({ id: 2, level: "over", enabled: false })],
    spikes: { day: "2026-12-23", rows: [{ appId: 1, name: "a", todayUsd: 9, ratio: 1.2, spiking: false }] },
    credits: [credit({ level: "ok" }), credit({ id: 8, enabled: false }), credit({ id: 9, level: "unknown" })],
  });
  assert.deepEqual(items, []);
});

test("依嚴重程度排序，安全類固定最前面而且不能關，其餘都能關", () => {
  const items = buildTodos({
    ...base,
    security: buildSecurityWarnings({ authDisabled: true, masterKeyTemplate: true, dbPasswordTemplate: true }),
    budgets: [budget(), budget({ id: 2, level: "over", scope: "app", app_name: "客服" }), budget({ id: 3, level: "critical" })],
    spikes: { day: "2026-12-23", rows: [{ appId: 5, name: "報表", todayUsd: 6, ratio: null, spiking: true }] },
    credits: [credit({ level: "empty", estimateTwd: -3 })],
    models: [model()],
    reminders: [{ kind: "billing", name: "某訂閱", href: "/subscriptions", days: -1, detail: "年繳續約，USD 120" }],
  });
  assert.deepEqual(items.map((i) => i.level), [
    "security", "security", "security", "over", "over", "over", "critical", "critical", "warn", "warn",
  ]);
  for (const i of items) {
    assert.equal(i.dismiss === null, i.level === "security", i.id);
    assert.ok(i.action || i.howto, `${i.id} 要有一顆按鈕`);
  }
  assert.ok(items[0].howto.steps.length >= 2, "修正步驟收在展開區");
});

test("文字保留舊橫幅的重點", () => {
  const text = (src) => buildTodos({ ...base, ...src })[0].text;
  assert.match(text({ budgets: [budget({ scope: "app", app_name: null })] }), /軟體已刪除.*85%.*US\$8\.50 \/ US\$10\.00/);
  assert.match(text({ credits: [credit()] }), /預估只剩 NT\$40（警示線 NT\$50）.*核對/);
  assert.match(text({ credits: [credit({ level: "empty" })] }), /預估已用完（帳單資料到 2026-12-21）/);
  assert.match(text({ models: [model()], modelCalls: { "gemini-old": 12 } }), /2026-12-26 停用，剩 3 天；最近 30 天用了 12 次/);
  assert.doesNotMatch(text({ models: [model()], modelCalls: null }), /最近 30 天/);
  assert.match(text({ models: [model({ days: -2 })] }), /已過期 2 天/);
  assert.match(text({ reminders: [{ kind: "review", name: "x", href: "/apps", days: 0, detail: "訂閱設定複查日" }] }), /就是今天/);
});

test("模型停用日要講清楚是誰宣告的", () => {
  const who = (over) => buildTodos({ ...base, models: [model(over)] })[0].howto.steps[0];
  assert.match(who({}), /接的是別家，不一定同一天停/);
  assert.match(who({ backendModel: "openrouter/x" }), /停用日是 OpenRouter 宣告的/);
  assert.match(who({ expiresFrom: "" }), /供應商宣告/);
});

test("沿用舊橫幅的儲存鍵與格式：已經按過的不會又冒出來", () => {
  const old = JSON.stringify({ period: base.period, ranks: { 1: 1 } });
  const d = (level) => buildTodos({ ...base, budgets: [budget({ level })] })[0].dismiss;
  assert.equal(d("warn").key, "costscale.dismiss.budget");
  assert.equal(shouldShow(parseStored(old), d("warn")), false);
  assert.equal(shouldShow(parseStored(old), d("critical")), true, "變得更嚴重要再出現");
  assert.equal(shouldShow(parseStored(old), { ...d("warn"), period: "下個月" }), true, "換月要再出現");
  assert.equal(shouldShow(parseStored(old), { ...d("warn"), id: "9" }), true, "新的一筆要出現");

  const spike = buildTodos({
    ...base,
    spikes: { day: "2026-12-23", rows: [{ appId: 5, name: "a", todayUsd: 6, ratio: 4, spiking: true }] },
  })[0].dismiss;
  assert.equal(spike.key, "costscale.dismiss.spike");
  assert.equal(shouldShow(parseStored(JSON.stringify({ period: "2026-12-23", ranks: { 5: 1 } })), spike), false);
});

test("從沒收起過要顯示；變輕不再提醒", () => {
  const d = (level) => buildTodos({ ...base, budgets: [budget({ level })] })[0].dismiss;
  assert.equal(shouldShow(null, d("warn")), true);
  const stored = withDismissed(null, d("critical"));
  assert.equal(shouldShow(stored, d("warn")), false, "收起時是快用完，現在降回接近上限");
  assert.equal(shouldShow(stored, d("over")), true);
});

test("花費暴增：同一天同一個軟體不重複，隔天或換軟體要出現", () => {
  const d = (day, appId) =>
    buildTodos({ ...base, spikes: { day, rows: [{ appId, name: "a", todayUsd: 6, ratio: 4, spiking: true }] } })[0].dismiss;
  const stored = withDismissed(null, d("2026-12-23", 5));
  assert.equal(shouldShow(stored, d("2026-12-23", 5)), false);
  assert.equal(shouldShow(stored, d("2026-12-23", 9)), true);
  assert.equal(shouldShow(stored, d("2026-12-24", 5)), true);
});

test("收起一項不影響同一類的其他項；壞掉的紀錄當成沒收起過", () => {
  const [a, b] = buildTodos({ ...base, budgets: [budget(), budget({ id: 2 })] }).map((i) => i.dismiss);
  const stored = withDismissed(null, a);
  assert.equal(shouldShow(stored, a), false);
  assert.equal(shouldShow(stored, b), true);
  const both = withDismissed(stored, b);
  assert.equal(shouldShow(both, a) || shouldShow(both, b), false);
  assert.equal(shouldShow(parseStored("{壞掉"), a), true);
});

test("到期提醒：收起後到了當天、逾期會再出現；改了日期也會", () => {
  const d = (days) =>
    buildTodos({ ...base, today: `2026-12-${23 - days}`, reminders: [{ kind: "review", name: "x", href: "/apps", days, detail: "" }] })[0]
      .dismiss;
  const stored = withDismissed(null, d(3));
  assert.equal(shouldShow(stored, d(2)), false, "隔天同一個到期日不重複出現");
  assert.equal(shouldShow(stored, d(0)), true);
  const other = buildTodos({ ...base, reminders: [{ kind: "review", name: "x", href: "/apps", days: 5, detail: "" }] })[0].dismiss;
  assert.equal(shouldShow(stored, other), true);
});

test("贈金校正之後再次見底要重新提醒", () => {
  const d = (over) => buildTodos({ ...base, credits: [credit(over)] })[0].dismiss;
  const stored = withDismissed(null, d());
  assert.equal(shouldShow(stored, d()), false);
  assert.equal(shouldShow(stored, d({ level: "empty" })), true);
  assert.equal(shouldShow(stored, d({ anchorDay: "2026-12-20" })), true);
});

// ── 取資料那一層：讀取失敗要說出來 ──
const fake = { failOn: null, calls: 0 };
globalThis.__FakePool = class {
  on() {}
  async query(sql) {
    fake.calls++;
    if (fake.failOn?.test(sql)) throw new Error("模擬查詢失敗");
    if (/has_app/.test(sql)) return { rows: [{ has_app: true, has_call: false, has_sub: false }] };
    return { rows: !/GROUP BY/i.test(sql) && /(SUM|COUNT)\(/i.test(sql) ? [{}] : [] };
  }
};
installHooks({ fakePg: true });
process.env.LITELLM_MASTER_KEY = "sk-0123456789abcdef0123456789abcdef";
process.env.DATABASE_URL = "postgresql://u:Xk29dkqLmz83@127.0.0.1:1/x";
delete process.env.AUTH_DISABLED;
const quiet = console.warn;
console.warn = () => {};
const { loadTodos } = await import("../lib/todo-data.ts");
const { loadOnboarding } = await import("../lib/onboarding-data.ts");
console.warn = quiet;

beforeEach(() => {
  fake.failOn = null;
  console.warn = () => {};
});

test("全部讀得到、沒有事項：不顯示，也不說讀不到", async () => {
  assert.deepEqual(await loadTodos(), { items: [], failed: [] });
});

for (const [name, re] of [
  ["預算", /FROM costscale\.budgets b/],
  ["花費暴增", /spike_alerts/],
  ["到期日", /review_at/],
  ["贈金餘額", /credit_pools/],
]) {
  test(`${name}讀取失敗時列出名稱，不當成沒事`, async () => {
    fake.failOn = re;
    assert.deepEqual((await loadTodos()).failed, [name]);
  });
}

test("上手清單：一項讀取失敗，只有那一步無法確認", async () => {
  fake.failOn = /FROM costscale\.subscriptions/;
  const o = await loadOnboarding();
  assert.equal(o.steps.find((s) => s.id === "subscription").done, null);
  assert.equal(o.steps.find((s) => s.id === "schedule").done, false);
});
