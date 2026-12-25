// 大屏：每一個查詢各自失敗、全部失敗時，伺服器回傳與面板文字都要寫「讀不到」，不可出現 0 或「沒有失敗」。
// 假的 pg 讓查詢真的丟錯；畫面用 react-dom/server 畫出來再看文字（圖表內容要在瀏覽器裡看）。
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installHooks } from "./ts-hooks.mjs";

const fake = { failOn: null, rows: {} };
const SQL = {
  month: /::int AS f\s+FROM "LiteLLM_SpendLogs"/,
  daily: /'YYYY-MM-DD'\) AS d,/,
  hourly: /date_trunc\('hour'/,
  failures: /error_information/,
  flows: /END AS mg,/,
  deployments: /GROUP BY model_id/,
  apps: /FROM costscale\.apps/,
  settings: /FROM costscale\.settings/,
  fx: /FROM costscale\.fx_rates/,
  alerts: /FROM costscale\.budget_alerts/,
  pools: /FROM costscale\.quota_pools/,
  cli: /FROM costscale\.cli_session_usage/,
  charges: /FROM costscale\.subscription_charges/,
  subs: /FROM costscale\.subscriptions/,
};
globalThis.__FakePool = class {
  on() {}
  async query(sql, params) {
    const key = Object.keys(SQL).find((k) => SQL[k].test(sql));
    if (!key) throw new Error("測試沒列到的查詢：" + sql.slice(0, 80));
    if (fake.failOn?.includes(key)) throw new Error("模擬查詢失敗");
    const v = fake.rows[key] ?? [];
    const rows = typeof v === "function" ? v(params, sql) : v;
    return { rows, rowCount: rows.length };
  }
};
globalThis.__h = createElement;
const chartStub = "export const use = () => {}; export const init = () => null; export const graphic = { LinearGradient: class {} };";
const names = (list) => list.map((n) => `export const ${n} = {};`).join("");
installHooks({
  fakePg: true,
  stubs: {
    "next/link": "export default (p) => globalThis.__h('a', { href: p.href }, p.children);",
    "next/navigation": "export const useRouter = () => ({ refresh() {} }); export const usePathname = () => '/'; export const useSearchParams = () => new URLSearchParams();",
    "echarts/core": chartStub,
    "echarts/charts": names(["LineChart", "PieChart", "GaugeChart", "BarChart", "LinesChart", "ScatterChart"]),
    "echarts/components": names(["GridComponent", "TooltipComponent", "LegendComponent", "TitleComponent", "MarkPointComponent"]),
    "echarts/renderers": names(["SVGRenderer"]),
  },
});
const uiIndex = new URL("../components/ui/index.tsx", import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/components/ui") return { url: uiIndex, shortCircuit: true };
    if (spec.startsWith("./") && ctx.parentURL?.includes("/components/ui/")) {
      const u = new URL(spec + ".tsx", ctx.parentURL);
      if (fs.existsSync(u)) return { url: u.href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.endsWith(".tsx")) return next(url, ctx);
    const { outputText } = ts.transpileModule(fs.readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

// 閘道設定檔也放假的；換工作目錄，才不會讀到專案真正的那一份。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bigscreen-"));
const cwd = process.cwd();
const config = path.join(tmp, "config.yaml");
const CONFIG = ["A", "B"]
  .map((k) => `  - model_name: free-pool\n    litellm_params:\n      model: gemini/x\n      api_key: os.environ/FREE_${k}\n`)
  .join("");
process.env.LITELLM_CONFIG_PATH = config;
process.env.LITELLM_BASE_URL = "http://127.0.0.1:1";
process.chdir(tmp);
console.warn = console.error = () => {};
const { getBigScreenData } = await import("../lib/bigscreen.ts");
const { default: SubscriptionValue } = await import("../app/(app)/_home/SubscriptionValue.tsx");
const db = await import("../lib/db.ts");
const { markLoadFailed } = await import("../lib/load-state.ts");
const { resolveRange } = await import("../lib/range.ts");
const { default: BigScreenClient } = await import("../app/bigscreen/BigScreenClient.tsx");
after(() => {
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true });
});

const at = new Date(Date.now() - 60_000);
const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const sub = (service, fee) => ({ id: 1, service, fee, status: "active", tax_pct: 0, currency: "USD", billing_cycle: "monthly", overseas: true });
const FULL = {
  month: [{ s: 95.1, n: 59, t: 59000, f: 3 }],
  daily: [{ d: today, s: 12.5, n: 7 }],
  hourly: [{ h: at.toISOString().slice(0, 13), n: 5 }],
  flows: [
    { api_key: "k1", mg: "model-a", n: 40, s: 80, t: 50000 },
    { api_key: "k9", mg: "model-b", n: 19, s: 15.1, t: 9000 },
  ],
  failures: [{ at, api_key: "k1", mg: "model-a", code: "500", cls: null, msg: "x" }],
  apps: [{ id: 1, name: "app-one", status: "active", vkey_id: "k1", retired_vkey_ids: [] }],
  fx: [{ rate: "32", source: "s", day: today }],
  alerts: [{ fired_at: at, level: "warn", app_name: "app-one", label: null, pct: 82 }],
  pools: [{ id: 1, model_name: "free-pool", key_count: 9, limit_rpd: 100, enabled: true, used_requests: 4, failed_requests: 0 }],
  cli: (_, sql) => (sql.includes("claude-code-local")
    ? [{ model: "claude-opus-5", input: 1e6, output: 1e6, cache_read: 0, cache_write: 0, cache_write_1h: 0 }]
    : []),
  subs: [sub("Claude", 20)],
};
const EMPTY = { month: [{ s: 0, n: 0, t: 0, f: 0 }], fx: FULL.fx };

beforeEach(() => {
  fake.failOn = null;
  fake.rows = FULL;
  fs.writeFileSync(config, `model_list:\n${CONFIG}`);
});

const PANELS = ["每日閘道花費", "模型用量", "免費額度", "本月呼叫", "本月 Token", "本月閘道花費", "流量拓撲",
  "近 24 小時每小時呼叫", "軟體費用排行", "訂閱省下多少", "最近異常"];

// 單獨的 0 或任何金額；標題列的「近 30 天」「00:00」不算
const ZERO = /NT\$|US\$|(^|\D)0(\D|$)/;

/** 畫面：每個面板的文字、有沒有畫圖。資料先過一次 JSON，與伺服器傳給瀏覽器時相同。 */
async function screen(skin = "cyber") {
  const data = await getBigScreenData();
  const html = renderToStaticMarkup(createElement(BigScreenClient, {
    data: JSON.parse(JSON.stringify(data)), numFont: "x", initialSkin: skin, assets: {},
  }));
  const text = (s) => s.replace(/<time>.*?<\/time>/g, "").replace(/<[^>]*>/g, "").replaceAll("&amp;", "&");
  const panels = {};
  for (const part of html.split("<section").slice(1)) {
    const body = part.split("</section>")[0].replace(/^[^>]*>/, "");
    const t = text(body);
    panels[PANELS.find((p) => t.startsWith(p))] = { text: t, chart: body.includes('class="bs-chart"') };
  }
  return { data, panels, all: text(html) };
}

// 查詢 → 代號、清單文字、整塊改寫成「讀不到」的面板、只有部分文字變動的面板
const COUNTERS = ["本月呼叫", "本月 Token", "本月閘道花費"];
const FLOWS = ["模型用量", "流量拓撲", "軟體費用排行"];
const CASES = {
  month: { code: "month", problem: "本月總量讀不到", blank: COUNTERS, partial: ["流量拓撲"] },
  daily: { code: "daily", problem: "每日花費讀不到", blank: ["每日閘道花費"] },
  hourly: { code: "hourly", problem: "近 24 小時讀不到", blank: ["近 24 小時每小時呼叫"] },
  flows: { code: "flows", problem: "軟體與模型流向讀不到", blank: FLOWS },
  failures: { code: "failures", problem: "失敗紀錄讀不到", blank: [], partial: ["最近異常"] },
  apps: { code: "apps", problem: "軟體清單讀不到", blank: ["軟體費用排行"], partial: ["流量拓撲", "最近異常"] },
  fx: { code: "fx", also: ["savings", "訂閱省下多少讀不到"], problem: "匯率讀不到", blank: ["訂閱省下多少"], partial: ["本月閘道花費", "軟體費用排行"] },
  alerts: { code: "alerts", problem: "預算告警讀不到", blank: [], partial: ["最近異常"] },
  pools: { code: "pools", problem: "免費額度讀不到", blank: ["免費額度"] },
  cli: { code: "savings", problem: "訂閱省下多少讀不到", blank: ["訂閱省下多少"] },
  charges: { code: "savings", problem: "訂閱省下多少讀不到", blank: ["訂閱省下多少"] },
  subs: { code: "savings", problem: "訂閱省下多少讀不到", blank: ["訂閱省下多少"] },
};

for (const [query, c] of Object.entries(CASES)) {
  test(`${query} 查詢失敗：回傳有代號`, async () => {
    fake.failOn = [query];
    const data = await getBigScreenData();
    assert.deepEqual(data.problems, [c.problem, ...(c.also ? [c.also[1]] : [])]);
    assert.deepEqual(data.unread, [c.code, ...(c.also ? [c.also[0]] : [])]);
  });
  test(`${query} 查詢失敗：面板寫讀不到，其他面板不變`, async () => {
    const ok = await screen();
    fake.failOn = [query];
    const { panels } = await screen();
    for (const name of PANELS) {
      const p = panels[name];
      if (c.blank.includes(name)) {
        assert.match(p.text, /讀不到/, name);
        assert.equal(p.chart, false, `${name} 不可畫空圖`);
        assert.doesNotMatch(p.text, ZERO, `${name} 不可有 0 或金額`);
      } else if (c.partial?.includes(name)) assert.match(p.text, /讀不到/, name);
      else assert.deepEqual(p, ok.panels[name], name);
    }
  });
}

test("設定值讀不到：匯率與訂閱都標示", async () => {
  fake.failOn = ["settings"];
  const { data, panels } = await screen();
  assert.deepEqual(data.unread, ["fx", "savings"]);
  assert.match(panels["訂閱省下多少"].text, /讀不到/);
  assert.match(panels["本月閘道花費"].text, /匯率讀不到，暫用 32\.00/);
});

test("閘道設定檔讀不到：免費額度照列並標示暫用手填把數", async () => {
  assert.equal((await getBigScreenData()).pools[0].keys, 2);
  fs.rmSync(config);
  const { data, panels } = await screen();
  assert.deepEqual(data.unread, ["keyCounts"]);
  assert.equal(data.pools[0].keys, 9);
  assert.match(panels["免費額度"].text, /暫用手填的 9 把/);
});

test("各把金鑰的用量讀不到：大屏沒用到，不報讀不到", async () => {
  fake.failOn = ["deployments"];
  assert.deepEqual((await getBigScreenData()).unread, []);
});

test("全部失敗：每一塊都寫讀不到，沒有 0、金額或沒有失敗", async () => {
  fake.failOn = Object.keys(SQL);
  fs.rmSync(config);
  for (const skin of ["cyber", "nerv", "cmd"]) {
    const { data, panels, all } = await screen(skin);
    assert.deepEqual([...data.unread].sort(), ["alerts", "apps", "daily", "failures", "flows", "fx", "hourly", "keyCounts", "month", "pools", "savings"]);
    assert.deepEqual([data.daily, data.hourly, data.apps, data.models, data.pools, data.events], [[], [], [], [], [], []]);
    for (const name of PANELS) {
      assert.match(panels[name].text, /讀不到/, name);
      assert.equal(panels[name].chart, false, name);
      assert.doesNotMatch(panels[name].text, ZERO, name);
    }
    assert.doesNotMatch(all, /沒有失敗的請求|無失敗請求|未歸戶|NT\$/);
  }
});

test("作戰指揮的橫幅：本月總量讀不到時不可寫無失敗請求", async () => {
  fake.failOn = ["month"];
  const { all } = await screen("cmd");
  assert.doesNotMatch(all, /本月無失敗請求/);
  assert.match(all, /本月失敗數讀不到/);
});

test("最近異常：只壞一個來源時，照列讀到的並標明另一個讀不到", async () => {
  fake.failOn = ["failures"];
  let t = (await screen()).panels["最近異常"].text;
  assert.match(t, /失敗的請求讀不到/);
  assert.match(t, /預算告警：app-one 已用 82%/);
  fake.failOn = ["alerts"];
  t = (await screen()).panels["最近異常"].text;
  assert.match(t, /預算告警讀不到/);
  assert.match(t, /供應商錯誤（500）/);
});

test("最近異常：讀到的那個是空的，不可寫成兩者都沒有", async () => {
  fake.rows = EMPTY;
  fake.failOn = ["failures"];
  let t = (await screen()).panels["最近異常"].text;
  assert.match(t, /失敗的請求讀不到/);
  assert.match(t, /最近沒有預算告警/);
  assert.doesNotMatch(t, /沒有失敗的請求/);
  fake.failOn = ["alerts"];
  t = (await screen()).panels["最近異常"].text;
  assert.match(t, /預算告警讀不到/);
  assert.match(t, /最近沒有失敗的請求/);
  assert.doesNotMatch(t, /沒有預算告警/);
});

test("軟體清單讀不到：流量不可標成未歸戶", async () => {
  fake.failOn = ["apps"];
  const { data, panels } = await screen();
  assert.deepEqual(data.apps.map((a) => [a.name, a.calls]), [["軟體名稱讀不到", 59]]);
  assert.match(data.events.map((e) => e.text).join("\n"), /軟體名稱讀不到 · model-a/);
  assert.match(panels["流量拓撲"].text, /軟體清單讀不到/);
  fake.failOn = null;
  assert.deepEqual((await getBigScreenData()).apps.map((a) => a.name), ["app-one", "未歸戶"]);
});

test("匯率讀不到：台幣旁邊都寫暫用的匯率", async () => {
  fake.failOn = ["fx"];
  const { panels } = await screen();
  for (const name of ["本月閘道花費", "軟體費用排行"]) assert.match(panels[name].text, /匯率讀不到，暫用 32\.50/, name);
  // 台幣月費要用匯率換，這一塊和總覽一樣整塊寫讀不到
  assert.match(panels["訂閱省下多少"].text, /讀不到/);
  assert.doesNotMatch(panels["訂閱省下多少"].text, /NT\$/);
  assert.doesNotMatch(panels["本月閘道花費"].text, /超過兩天/);
});

test("真的是 0：照樣顯示 0 與沒有失敗，不出現讀不到", async () => {
  fake.rows = EMPTY;
  const { data, panels, all } = await screen("cmd");
  assert.deepEqual(data.unread, []);
  assert.doesNotMatch(all, /讀不到/);
  assert.match(panels["本月呼叫"].text, /失敗 0 次（0%）/);
  assert.match(panels["最近異常"].text, /最近沒有失敗的請求，也沒有預算告警/);
  assert.match(all, /本月無失敗請求/);
  assert.equal(data.hourly.length, 24);
});

// ── 訂閱省下多少：和總覽同一支計算，數字與結論要一致 ──
const SAVINGS = {
  save: [sub("Claude", 20)],
  over: [sub("Claude", 200)],
  flip: [sub("Claude", 20), sub("ChatGPT", 20)],
  unknown: [sub("ChatGPT", 20)],
  empty: [],
};
/** 總覽「訂閱划不划算」用同一份資料畫出來的文字。 */
async function homeText() {
  const range = resolveRange({});
  const fx = await db.getFxRate();
  const html = renderToStaticMarkup(createElement(SubscriptionValue, {
    periodLabel: "本月", unfinished: true, fx, unit: markLoadFailed({ windowFrom: null, rows: [] }),
    savings: await db.getSubscriptionSavings(new Date(range.from), new Date(range.to), fx.rate),
    subscriptions: await db.listSubscriptions(),
  }));
  return html.replace(/<[^>]*>/g, "");
}
for (const [verdict, subs] of Object.entries(SAVINGS)) {
  test(`訂閱省下多少：${verdict}，和總覽的數字相同`, async () => {
    fake.rows = { ...FULL, subs, ...(verdict === "unknown" || verdict === "empty" ? { cli: [] } : {}) };
    const { data, panels } = await screen();
    const v = data.savings, t = panels["訂閱省下多少"].text, home = await homeText();
    const nt = (n) => `NT$${Math.abs(n).toLocaleString("en-US")}`;
    assert.equal(v.verdict, verdict);
    assert.doesNotMatch(t, /NT\$-/);
    if (verdict === "empty") {
      assert.match(t, /還沒有訂閱可以比/);
      assert.match(home, /還沒有訂閱可以比/);
      assert.doesNotMatch(t, /NT\$|本月省下|多付/);
      return;
    }
    if (verdict === "unknown") {
      assert.match(t, /還算不出來/);
      assert.match(home, /還算不出訂閱划不划算/);
      assert.doesNotMatch(t, /本月省下|多付/);
    } else {
      const over = v.saved < 0;
      assert.ok(t.includes(`${nt(v.saved)}${over ? "本月多付" : "本月省下"}`), t);
      assert.ok(home.includes(`${over ? "多付" : "省下"} ${nt(v.saved)}`), home);
      if (verdict === "flip") {
        assert.ok(t.includes(`只看算得出用量的，省下 ${nt(v.savedMeasured)}`), t);
        assert.ok(home.includes(`省下 ${nt(v.savedMeasured)}`), home);
      }
    }
    if (v.unknownCount > 0) {
      assert.ok(t.includes(`含 ${v.unknownCount} 個還算不出用量的訂閱，月費 ${nt(v.unknownFee)}`), t);
      assert.ok(home.includes(nt(v.unknownFee)), home);
    } else assert.doesNotMatch(t, /算不出用量/);
  });
}

test("訂閱省下多少：有用量但沒登記月費，不可以算成整筆省下", async () => {
  fake.rows = { ...FULL, subs: [] };
  const { data, panels } = await screen();
  assert.equal(data.savings.verdict, "unknown");
  assert.match(panels["訂閱省下多少"].text, /還算不出來.*Claude Code 有用量，但沒有登記月費/);
  assert.doesNotMatch(panels["訂閱省下多少"].text, /本月省下/);
});

// ── 讀得到但沒有資料：每一塊都要說一句，不可留白，也不可寫成讀不到 ──
const NONE = {
  "每日閘道花費": /近 30 天還沒有呼叫/,
  "模型用量": /這個月還沒有呼叫/,
  "免費額度": /還沒有設定免費額度/,
  "本月呼叫": /這個月還沒有呼叫/,
  "流量拓撲": /這個月還沒有呼叫/,
  "近 24 小時每小時呼叫": /近 24 小時沒有呼叫/,
  "軟體費用排行": /這個月還沒有軟體花費/,
  "訂閱省下多少": /還沒有訂閱可以比/,
  "最近異常": /最近沒有失敗的請求，也沒有預算告警/,
};
for (const skin of ["cyber", "nerv", "cmd"]) {
  test(`全部沒有資料（${skin}）：每一塊都有一句說明，不畫空圖`, async () => {
    fake.rows = EMPTY;
    const { panels } = await screen(skin);
    for (const [name, words] of Object.entries(NONE)) {
      assert.match(panels[name].text, words, name);
      assert.doesNotMatch(panels[name].text, /讀不到/, name);
      assert.equal(panels[name].chart, false, name);
    }
  });
}

test("三個大數字是 0 時照樣顯示 0，說明只能接在後面", async () => {
  fake.rows = EMPTY;
  const { panels } = await screen();
  assert.match(panels["本月呼叫"].text, /^本月呼叫0次失敗 0 次（0%） · 這個月還沒有呼叫$/);
  assert.match(panels["本月 Token"].text, /^本月 Token0/);
  assert.match(panels["本月閘道花費"].text, /^本月閘道花費US\$0\.00約 NT\$0/);
});

test("有資料時不出現沒有資料的說明", async () => {
  const { panels } = await screen();
  for (const [name, words] of Object.entries(NONE)) assert.doesNotMatch(panels[name].text, words, name);
});

test("有軟體但這個月沒有呼叫：拓撲與排行照列軟體，拓撲另外說明", async () => {
  fake.rows = { ...EMPTY, apps: FULL.apps };
  const { data, panels } = await screen();
  assert.deepEqual(data.apps.map((a) => [a.name, a.idle]), [["app-one", true]]);
  assert.equal(panels["流量拓撲"].chart, true);
  assert.match(panels["流量拓撲"].text, /這個月還沒有呼叫/);
  assert.equal(panels["軟體費用排行"].chart, true);
});

test("免費額度全部停用：寫停用，不寫還沒有設定", async () => {
  fake.rows = { ...FULL, pools: FULL.pools.map((p) => ({ ...p, enabled: false })) };
  const { panels } = await screen();
  assert.match(panels["免費額度"].text, /免費額度都停用了/);
  assert.doesNotMatch(panels["免費額度"].text, /還沒有設定|讀不到/);
  assert.equal(panels["免費額度"].chart, false);
});

test("匯率過期：花費那格寫「匯率過期」，不寫長句", async () => {
  fake.rows = { ...FULL, fx: [{ rate: "32", source: "s", day: "2020-01-01" }] };
  const { data, panels } = await screen("cmd");
  assert.equal(data.fx.stale, true);
  assert.match(panels["本月閘道花費"].text, / · 匯率過期 32\.\d\d$/);
});

test("三個大數字：金額有千分位，並把位數交給樣式縮字", async () => {
  fake.rows = { ...FULL, month: [{ s: 123456.78, n: 1234567, t: 123456789012, f: 3 }] };
  const { panels } = await screen();
  assert.match(panels["本月閘道花費"].text, /^本月閘道花費US\$123,456\.78約/);
  assert.match(panels["本月呼叫"].text, /^本月呼叫1,234,567次/);
  assert.match(panels["本月 Token"].text, /^本月 Token123,456,789,012/);
  const html = renderToStaticMarkup(createElement(BigScreenClient, {
    data: JSON.parse(JSON.stringify(await getBigScreenData())), numFont: "x", initialSkin: "cmd", assets: {},
  }));
  assert.deepEqual([...html.matchAll(/class="bs-digits" style="([^"]*)"/g)].map((m) => m[1]),
    ["--n:7;--m:2;--u:29px", "--n:12;--m:3;--u:0px", "--n:8;--m:2;--u:46px"]);
});
