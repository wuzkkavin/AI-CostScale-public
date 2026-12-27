// 預算檢查：讀不到資料時不可寄錯信、不可寫錯告警，也不可無聲無息。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fake, reset, req, queries } from "./fake-api.mjs";

const check = await import("../app/api/budgets/check/route.ts");
const run = async (query = "") => {
  const res = await check.POST(req("POST", `/api/budgets/check${query}`, { token: "test-cron-token" }));
  assert.equal(res.status, 200);
  return res.json();
};

const Q = {
  budgets: /FROM costscale\.budgets b/,
  gateway: /GROUPING SETS/,
  gatewayGoogle: /custom_llm_provider = 'vertex_ai'/,
  google: /FROM costscale\.gcp_usage/,
  apps: /FROM costscale\.apps\s+ORDER BY/,
  pools: /FROM costscale\.credit_pools/,
  grants: /FROM costscale\.credit_pool_grants/,
  billing: /FROM costscale\.billing_daily/,
  settings: /FROM costscale\.settings/,
  spikes: /spike_alerts sa/,
};
const budget = (id, patch) => ({
  id, scope: "global", app_id: null, app_name: null, label: null, monthly_limit: 100, warn_pct: 80, critical_pct: 95,
  include_gcp: true, enabled: true, ...patch,
});
const GLOBAL = budget(1);
const GLOBAL_NO_GOOGLE = budget(2, { include_gcp: false, label: "只看轉送" });
const APP = budget(3, { scope: "app", app_id: 9, app_name: "app-nine", monthly_limit: 40 });

/** 本系統轉送 60（其中 Google 50）、Google 雲端共 70：全部軟體合計實際 80，直接相加會變成 130。 */
function world({ budgets = [GLOBAL], pool = false, minUsd = "100000", failOn = null } = {}) {
  const alerts = new Set();
  const once = (keyOf) => (p) => {
    const key = keyOf(p);
    if (alerts.has(key)) return [];
    alerts.add(key);
    return [{ id: alerts.size }];
  };
  reset({
    failOn,
    rows: [
      [/INSERT INTO costscale\.budget_alerts/, once((p) => `b${p[0]}-${p[1]}-${p[2]}`)],
      [/INSERT INTO costscale\.spike_alerts/, once((p) => `s${p[0]}-${p[1]}`)],
      [/UPDATE costscale\.credit_pools/, [{ id: 5 }]],
      [Q.budgets, budgets],
      [Q.gateway, [{ grp: "total", name: null, spend: 60 }, { grp: "key", name: "k9", spend: 60 }]],
      [Q.gatewayGoogle, [{ usd: 50 }]],
      [Q.google, [{ model: "g", est_cost: 70 }]],
      [Q.apps, [{ id: 9, name: "app-nine", vkey_id: "k9", retired_vkey_ids: [] }]],
      [Q.pools, pool ? [{ id: 5, label: "帳號甲", billing_source: "x", anchor: 100, anchor_day: "2026-12-01", warn: 50, enabled: true, alerted_at: null, grants: null, used: 80, other_ccy: 0, burn: 80, burn_days: 2 }] : []],
      [Q.settings, [{ key: "spike_min_usd", value: minUsd }]],
      [Q.spikes, [{ id: 9, name: "app-nine", today: 20, baseline: 1, alerted: false }]],
    ],
  });
}
const subjects = () => fake.mails.map((m) => m.subject);
const alertWrites = () => queries(/(INSERT INTO|UPDATE|DELETE FROM) costscale\.(?!settings)/);
const checkedAt = () => queries(/INSERT INTO costscale\.settings/);

beforeEach(() => reset());

test("資料都讀得到、真的超標：寄一封，而且只寄一封", async () => {
  world({ budgets: [budget(1, { monthly_limit: 70 })] });
  const first = await run();
  assert.deepEqual([first.newlyFired, first.failed], [1, 0]);
  await run();
  assert.deepEqual(subjects(), ["[CostScale] 全部軟體合計 已超出本月預算"]);
  assert.match(fake.mails[0].text, /直接呼叫 Google 雲端的（估算）：US\$20/);
});

test("信裡的預算名稱不重複；自己取了名稱的，補上算的是誰", async () => {
  world({
    budgets: [
      budget(1, { monthly_limit: 70 }),
      budget(2, { monthly_limit: 70, label: "只看轉送" }),
      { ...APP, id: 3 },
      { ...APP, id: 4, label: "客服" },
    ],
  });
  await run();
  assert.deepEqual(
    fake.mails.map((m) => m.text.split("\n")[0]),
    ["預算：全部軟體合計", "預算：只看轉送（全部軟體合計）", "預算：app-nine", "預算：客服（app-nine）"]
  );
  for (const { text } of fake.mails) {
    assert.match(text, /每月預算：US\$.*第一次通知.*第二次通知.*「預算告警」頁/s);
    assert.doesNotMatch(text, /月上限：|警示|嚴重/);
  }
});

test("資料都讀得到、沒有超標：不寄信，也沒有失敗", async () => {
  world({ budgets: [budget(1, { monthly_limit: 125 })] });
  const r = await run();
  assert.deepEqual([r.checked, r.newlyFired, r.failed, fake.mails.length, alertWrites().length], [1, 0, 0, 0, 0]);
});

// [讀不到什麼, 查詢, 預算, 白話名稱]
for (const [title, failOn, budgets, source] of [
  // 扣除額讀不到時會算成 60+70=130，超過 125 而誤報
  ["轉送的 Google 花費（扣除額）", Q.gatewayGoogle, [budget(1, { monthly_limit: 125 })], "經本系統轉送的 Google 花費"],
  ["閘道花費，實際已超標", Q.gateway, [budget(1, { monthly_limit: 20 })], "經本系統轉送的花費"],
  // 光轉送的 60 還沒到門檻：不確定
  ["Google 雲端用量，已知的部分還沒到門檻", Q.google, [budget(1, { monthly_limit: 78 })], "Google 雲端用量"],
  ["軟體清單，單一軟體實際已超標", Q.apps, [APP], "軟體清單"],
]) {
  test(`讀不到${title}：不寄信、不寫告警，並列出原因`, async () => {
    world({ budgets, failOn });
    const r = await run();
    assert.equal(fake.mails.length, 0);
    assert.equal(alertWrites().length, 0);
    assert.deepEqual([r.checked, r.newlyFired, r.failed], [0, 0, 1]);
    assert.deepEqual(r.unread, [source]);
    assert.equal(r.failures[0].name, `讀不到：${source}`);
    assert.match(r.failures[0].error, /這次沒有檢查這些預算：(全部軟體合計|app-nine)/);
  });
}

test("預算清單讀不到：要回報失敗，不可當成沒有預算", async () => {
  world({ failOn: Q.budgets });
  const r = await run();
  assert.deepEqual([r.failed, r.unread, fake.mails.length], [1, ["預算清單"], 0]);
});

test("只有軟體清單讀不到：全部軟體合計預算照常通知，單一軟體的略過", async () => {
  world({ budgets: [GLOBAL, APP], failOn: Q.apps });
  fake.rows.find(([re]) => re === Q.budgets)[1] = [budget(1, { monthly_limit: 70 }), APP];
  const r = await run();
  assert.deepEqual(subjects(), ["[CostScale] 全部軟體合計 已超出本月預算"]);
  assert.deepEqual([r.checked, r.newlyFired, r.failed], [1, 1, 1]);
});

test("Google 雲端讀不到：不併計它的全部軟體合計預算與單一軟體照常通知，信裡不寫錯的金額", async () => {
  world({ budgets: [budget(1, { monthly_limit: 78 }), { ...GLOBAL_NO_GOOGLE, monthly_limit: 50 }, APP], failOn: Q.google });
  const r = await run();
  assert.deepEqual(subjects(), ["[CostScale] 只看轉送 已超出本月預算", "[CostScale] app-nine 已超出本月預算"]);
  assert.match(fake.mails[0].text, /直接呼叫 Google 雲端的（估算）：這次讀不到/);
  assert.equal(r.failed, 1);
  assert.equal(r.failures[0].error, "這次沒有檢查這些預算：全部軟體合計");
});

// 轉送 60 就已達門檻。扣除額讀不到時若拿 60+70=130 去算，等級會變成 over，信上的金額也是錯的
for (const [title, failOn, source] of [
  ["Google 雲端用量", Q.google, "Google 雲端用量"],
  ["扣除額", Q.gatewayGoogle, "經本系統轉送的 Google 花費"],
]) {
  for (const [limit, subject] of [
    [50, "[CostScale] 全部軟體合計 已超出本月預算"],
    [62, "[CostScale] 全部軟體合計 已用掉至少 97% 的本月預算，快用完了"],
    [70, "[CostScale] 全部軟體合計 已用掉至少 86% 的本月預算"],
  ]) {
    test(`${title}讀不到，但光轉送的花費已達門檻（上限 ${limit}）：照常通知並註明，恢復後不重複寄`, async () => {
      world({ budgets: [budget(1, { monthly_limit: limit })], failOn });
      const r = await run();
      assert.deepEqual(subjects(), [subject]);
      assert.match(fake.mails[0].text, /已花費：至少 US\$60/);
      assert.match(fake.mails[0].text, /有部分花費讀不到，實際只會更高/);
      assert.deepEqual([r.checked, r.newlyFired, r.failed, r.unread], [1, 1, 1, [source]]);
      assert.match(r.failures[0].error, /光靠讀得到的花費就已達門檻，照常通知：全部軟體合計/);
      await run();
      assert.equal(fake.mails.length, 1);
    });
  }
}

test("部分讀不到時寄過「已超出」，恢復正常後同一個月不再寄", async () => {
  world({ budgets: [budget(1, { monthly_limit: 50 })], failOn: Q.google });
  await run();
  fake.failOn = null;
  const r = await run();
  assert.deepEqual([fake.mails.length, r.newlyFired, r.failed], [1, 0, 0]);
});

test("停用的預算不檢查，它的來源讀不到也不算失敗", async () => {
  world({ budgets: [{ ...GLOBAL, enabled: false }], failOn: Q.google });
  assert.equal((await run()).failed, 0);
});

test("贈金低於警示線：讀得到時寄一封", async () => {
  world({ budgets: [], pool: true });
  const r = await run();
  assert.deepEqual([r.creditFired.length, r.failed, fake.mails.length], [1, 0, 1]);
});

for (const [title, failOn] of [["贈金帳號", Q.pools], ["補記的贈金", Q.grants], ["雲端帳單", Q.billing]]) {
  test(`${title}讀不到：不寄信、不動已寄過的狀態，要回報；預算照常通知`, async () => {
    world({ budgets: [budget(1, { monthly_limit: 70 })], pool: true, failOn });
    const r = await run();
    assert.deepEqual(subjects(), ["[CostScale] 全部軟體合計 已超出本月預算"]);
    assert.equal(queries(/UPDATE costscale\.credit_pools/).length, 0);
    assert.deepEqual([r.failed, r.unread], [1, ["贈金帳號或雲端帳單"]]);
  });
}

test("單日暴增：讀得到時照設定的門檻判斷，超過才寄，一天一封", async () => {
  world({ budgets: [] });
  assert.equal((await run()).spikeFired.length, 0);
  world({ budgets: [], minUsd: "5" });
  await run();
  await run();
  assert.deepEqual(subjects(), ["[CostScale] app-nine 今天花費暴增（平常的 20.0 倍）"]);
});

for (const [title, failOn, source] of [
  // 使用者設的門檻是 100000；退回預設的 0.5 就會誤報
  ["門檻設定", Q.settings, "單日暴增的門檻設定"],
  ["每日花費", Q.spikes, "各軟體的每日花費"],
]) {
  test(`單日暴增的${title}讀不到：不判斷、不寄信、不寫紀錄，要回報`, async () => {
    world({ budgets: [], failOn });
    const r = await run();
    assert.deepEqual([fake.mails.length, alertWrites().length, r.spikes.spiking.length], [0, 0, 0]);
    assert.deepEqual([r.failed, r.unread], [1, [source]]);
    assert.ok(r.spikes.error);
  });
}

test("試跑（dry=1）也看得到讀不到的來源，而且不寫任何東西", async () => {
  world({ failOn: Q.google });
  const r = await run("?dry=1");
  assert.deepEqual([r.dryRun, r.failed, alertWrites().length], [true, 1, 0]);
});

test("檢查完記下時間，部分讀不到也記；試跑不記", async () => {
  world({ failOn: Q.gateway });
  await run();
  assert.equal(checkedAt().length, 1);
  assert.equal(checkedAt()[0].params[0], "budget_checked_at");
  assert.ok(Math.abs(Date.parse(checkedAt()[0].params[1]) - Date.now()) < 60_000);
  world();
  await run("?dry=1");
  assert.equal(checkedAt().length, 0);
});

test("檢查只用到預算、花費、贈金與暴增的來源；匯率與訂閱不參與判斷", async () => {
  world({ budgets: [GLOBAL, APP], pool: true });
  await run();
  assert.equal(queries(/fx_rates|costscale\.subscription/).length, 0);
});

// ── 排程腳本怎麼處理回應 ──
// Windows 的 bash 會先找到 WSL，所以指定 Git Bash；沒有就略過。
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const skip = process.platform === "win32" && !existsSync(bash) ? "這台電腦沒有 Git Bash" : false;

const SITE = "PUBLIC_DASHBOARD_URL=https://dash.example.test/\n";
/** container：儀表板容器裡的環境變數。url 是腳本最後呼叫的網址。 */
function runScript({ body = "", code = "200", curlExit = 0, env = "ALERT_CRON_TOKEN=t\n" + SITE, container = {}, compose = "" }) {
  const dir = mkdtempSync(path.join(tmpdir(), "check-budgets-"));
  try {
    const source = readFileSync(new URL("../../scripts/check-budgets.sh", import.meta.url), "utf8");
    const cd = '\ncd "$(dirname "$0")/.."\n';
    assert.ok(source.includes(cd));
    // curl 與 docker 換成函式：不會連到任何網站或容器
    const fakes = [
      'curl() { printf "%s" "${!#}" > url.txt; printf "%s\\n" "$@" > args.txt; printf "%s\\n%s" "$FAKE_BODY" "$FAKE_CODE"; return "$FAKE_EXIT"; }',
      // FAKE_COMPOSE：docker compose 讀到的 .env；沒給就當成舊版，不支援直接列出來
      'docker() { if [ "$1" = compose ]; then [ -n "$FAKE_COMPOSE" ] && printf "%s\\n" "$FAKE_COMPOSE"; elif [ "$1" = ps ]; then [ -z "$FAKE_BOX" ] || echo box; else eval "printf %s \\"\\${BOX_$4:-}\\""; fi; }',
    ];
    writeFileSync(path.join(dir, "run.sh"), source.replace(cd, () => `\n${fakes.join("\n")}\n`));
    writeFileSync(path.join(dir, ".env"), env);
    const r = spawnSync(bash, ["run.sh"], {
      cwd: dir, encoding: "utf8", windowsHide: true,
      env: { ...process.env, FAKE_COMPOSE: compose, FAKE_BODY: body, FAKE_CODE: code, FAKE_EXIT: String(curlExit),
        FAKE_BOX: Object.keys(container).length ? "1" : "", ...Object.fromEntries(Object.entries(container).map(([k, v]) => [`BOX_${k}`, v])) },
    });
    const url = path.join(dir, "url.txt");
    urlCalled = existsSync(url) ? readFileSync(url, "utf8") : null;
    tokenSent = existsSync(url) ? /Bearer (.*)/.exec(readFileSync(path.join(dir, "args.txt"), "utf8"))[1] : null;
    return { exit: r.status, log: r.stdout };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

let urlCalled = null;
let tokenSent = null;

test("排程腳本：.env 的值以 docker compose 讀到的為準；docker compose 太舊時自己找，後面那一行算數", { skip }, () => {
  const env = `export ALERT_CRON_TOKEN = "t1" # 註解\nPUBLIC_DASHBOARD_URL: https://dash.example.test\n`;
  runScript({ env, compose: "ALERT_CRON_TOKEN=t1\nPUBLIC_DASHBOARD_URL=https://dash.example.test" });
  assert.deepEqual([tokenSent, urlCalled], ["t1", "https://dash.example.test/api/budgets/check"]);
  runScript({ env: `ALERT_CRON_TOKEN=old\nALERT_CRON_TOKEN="a=b="\r\n${SITE}` });
  assert.equal(tokenSent, "a=b=");
  const blank = runScript({ env: `ALERT_CRON_TOKEN=""\n${SITE}`, compose: "ALERT_CRON_TOKEN=\nX=1" });
  assert.match(blank.log, /未設定 ALERT_CRON_TOKEN/);
});

test("排程腳本讀 .env 都用同一段 env_get，不直接找那一行", () => {
  const at = (n) => readFileSync(new URL(`../../scripts/${n}`, import.meta.url), "utf8");
  const part = (s) => /env_get\(\) \{\n[\s\S]*?\n\}\n/.exec(s)?.[0];
  const names = ["check-budgets.sh", "run-billing-fetch.sh", "run-board-sync.sh", "run-fx-fetch.sh", "run-gcp-fetch.sh", "run-sub-usage-fetch.sh"];
  for (const n of names) {
    assert.ok(part(at(n)), n);
    assert.equal(part(at(n)), part(at(names[0])), n);
    assert.doesNotMatch(at(n).replace(part(at(n)), ""), /grep[^\n]*\.env/, n);
  }
});

test("排程腳本：網址先看 .env，再問儀表板容器；都沒有就留紀錄、結束碼 1，不會去呼叫別人的網址", { skip }, () => {
  runScript({});
  assert.equal(urlCalled, "https://dash.example.test/api/budgets/check");
  const env = "ALERT_CRON_TOKEN=t\nPUBLIC_DASHBOARD_URL=\n";
  runScript({ env, container: { AUTH_URL: "https://box.example.test" } });
  assert.equal(urlCalled, "https://box.example.test/api/budgets/check");
  const none = runScript({ env });
  assert.deepEqual([none.exit, urlCalled], [1, null]);
  assert.match(none.log, /不知道儀表板網址，這次沒有檢查/);
});

test("排程腳本：有讀不到的資料時寫進紀錄，結束碼 1", { skip }, async () => {
  world({ failOn: Q.gateway });
  const r = runScript({ body: JSON.stringify(await run()) });
  assert.equal(r.exit, 1);
  assert.match(r.log, /有項目沒有檢查成功.*讀不到：經本系統轉送的花費/);
});

test("排程腳本：一切正常不留紀錄；有發出通知時留紀錄，結束碼都是 0", { skip }, async () => {
  world({ budgets: [budget(1, { monthly_limit: 1000 })] });
  assert.deepEqual(runScript({ body: JSON.stringify(await run()) }), { exit: 0, log: "" });
  world({ budgets: [budget(1, { monthly_limit: 70 })] });
  const fired = runScript({ body: JSON.stringify(await run()) });
  assert.equal(fired.exit, 0);
  assert.match(fired.log, /"newlyFired":1/);
});

test("排程腳本：連不到、非 200、200 但不是檢查結果，都有紀錄且結束碼非 0", { skip }, () => {
  const down = runScript({ code: "000", curlExit: 7 });
  assert.equal(down.exit, 7);
  assert.match(down.log, /連不到儀表板/);
  const denied = runScript({ code: "401", body: '{"error":"token 不正確"}' });
  assert.equal(denied.exit, 1);
  assert.match(denied.log, /HTTP 401/);
  const html = runScript({ body: "<html>登入</html>" });
  assert.equal(html.exit, 1);
  assert.match(html.log, /有項目沒有檢查成功/);
});

test("排程腳本：沒設定 token（空的，或 .env 裡根本沒有那一行）都留紀錄再結束，結束碼 0", { skip }, () => {
  for (const env of ["ALERT_CRON_TOKEN=\n", "OTHER=1\n"]) {
    const r = runScript({ env });
    assert.equal(r.exit, 0);
    assert.match(r.log, /未設定 ALERT_CRON_TOKEN，略過/);
  }
});

test("排程腳本：只發出贈金或單日暴增通知時也留一行紀錄", { skip }, async () => {
  for (const [patch, field] of [[{ pool: true }, "creditFired"], [{ minUsd: "5" }, "spikeFired"]]) {
    world({ budgets: [], ...patch });
    const body = await run();
    assert.deepEqual([body.newlyFired, body[field].length], [0, 1]);
    const r = runScript({ body: JSON.stringify(body) });
    assert.equal(r.exit, 0);
    assert.equal(r.log.trim().split("\n").length, 1);
    assert.match(r.log, new RegExp(field));
  }
});
