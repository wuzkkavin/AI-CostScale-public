import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";
import { readFileSync } from "node:fs";
installHooks();
const { buildSettingsOverview } = await import("../lib/settings-overview.ts");
const { SETTING_KEYS } = await import("../lib/subs-validate.ts");
const { footerCredit } = await import("../lib/public-urls.ts");
const { modelExpiryWarnDays } = await import("../lib/todo-data.ts");

const facts = {
  settings: { fx_usd_twd: "32", fx_markup_pct: "1.5", spike_multiplier: "4", board_tracked: '["a/b","c/d"]' },
  fx: { rate: 32.48, auto: true, day: "2026-12-22" },
  budgets: { total: 2, enabled: 1 },
  hardLimits: { apps: 3, limited: 0 },
  creditWarnings: [],
  freeQuotas: { total: 0, limited: 0 },
  modelExpiryDays: 10,
  recipients: [],
  mailReady: false,
  dashboardUrl: "https://cost.example.com",
  gatewayUrl: null,
  installDir: null,
  passwordLogin: false,
  googleLogin: false,
  footer: null,
  spikeDefaults: { multiplier: 3, minUsd: 0.5 },
};
const find = (groups, name) => groups.flatMap((g) => g.items).find((i) => i.name === name);

test("資料庫的值與預設值", () => {
  const g = buildSettingsOverview(facts, {});
  assert.equal(find(g, "單日暴增的倍數").value, "平常的 4 倍");
  assert.equal(find(g, "單日暴增的最低金額").value, "US$0.50");
  assert.equal(find(g, "追蹤的 GitHub 專案").value, "2 個");
  assert.equal(find(g, "每月硬上限").state, "unset");
  assert.equal(find(g, "閘道網址").value, "還沒設定");
});

test("讀取失敗要說讀取失敗，不能顯示成還沒設定或 0", () => {
  const g = buildSettingsOverview(
    { ...facts, settings: null, fx: null, budgets: null, hardLimits: null, creditWarnings: null, freeQuotas: null },
    {}
  );
  const names = ["目前的換算匯率", "備用匯率", "國外交易手續費", "免費額度的每日上限", "預算提醒", "每月硬上限",
    "單日暴增的倍數", "單日暴增的最低金額", "贈金警示線", "追蹤的 GitHub 專案", "軟體分類清單", "開啟工具清單"];
  for (const n of names) assert.equal(find(g, n).value, "讀取失敗", n);
});

test("密鑰的值不會出現在輸出裡，範本值會被指出來", () => {
  const secrets = ["LITELLM_MASTER_KEY", "AUTH_SECRET", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET", "ALERT_CRON_TOKEN", "OTEL_INGEST_TOKEN",
    "HUB_API_TOKEN", "BOARD_PUSH_TOKEN", "GITHUB_TOKEN", "GITHUB_TOKENS", "SMTP_PASS", "SMTP_USER", "SMTP_HOST"];
  const env = Object.fromEntries(secrets.map((k) => [k, `Zq7-not-to-be-shown-${k.length}-abcdefgh`]));
  env.DATABASE_URL = "postgresql://u:Zq7-not-to-be-shown-db@db:5432/x";
  assert.doesNotMatch(JSON.stringify(buildSettingsOverview(facts, env)), /Zq7/);
  const g = buildSettingsOverview(facts, { ALERT_CRON_TOKEN: "change-me-cron-token", LITELLM_MASTER_KEY: "" });
  assert.equal(find(g, "定時檢查的通行碼").state, "alert");
  assert.equal(find(g, "閘道主金鑰").value, "還沒設定");
});

test("每一項都說得出去哪裡改；可寫入的設定鍵與 compose 傳進儀表板的變數都有列", () => {
  const items = buildSettingsOverview(facts, {}).flatMap((g) => g.items);
  for (const i of items) assert.ok(i.link || i.env?.length, i.name);
  assert.equal(SETTING_KEYS.length, 4, "新增可寫入的設定鍵時，設定總覽也要加一項");

  const compose = readFileSync(new URL("../../docker-compose.yml", import.meta.url), "utf8");
  const block = compose.slice(compose.indexOf("  dashboard:"));
  const passed = [...block.slice(0, block.indexOf("    volumes:")).matchAll(/^ {6}([A-Z_]+):/gm)].map((m) => m[1]);
  const listed = new Set(items.flatMap((i) => i.env ?? []));
  // 前兩個對應到清單上的另一個名稱，最後一個不需要使用者知道
  const known = { DATABASE_URL: "DB_PASSWORD", BRIDGE_CONFIGURED: "BRIDGE_TOKEN", AUTH_TRUST_HOST: null };
  const missing = passed.filter((k) => (k in known ? known[k] && !listed.has(known[k]) : !listed.has(k)));
  assert.deepEqual(missing, []);

  // 反過來：清單上叫人去 .env 改的，compose 沒傳進容器的話改了也不會生效
  const arrives = new Set(passed.flatMap((k) => [k, known[k]]));
  assert.deepEqual([...listed].filter((k) => !arrives.has(k)), []);
});

test("沒填時 compose 會傳空字串，提醒天數要退回預設的 10 天", async () => {
  const before = process.env.MODEL_EXPIRY_WARN_DAYS;
  try {
    for (const [value, days] of [["", 10], [" ", 10], ["0", 10], ["x", 10], ["5", 5]]) {
      process.env.MODEL_EXPIRY_WARN_DAYS = value;
      assert.equal(modelExpiryWarnDays(), days, `「${value}」`);
    }
  } finally {
    if (before === undefined) delete process.env.MODEL_EXPIRY_WARN_DAYS;
    else process.env.MODEL_EXPIRY_WARN_DAYS = before;
  }
});

test("頁尾：沒設定就沒有署名，網址只收 http(s)", () => {
  assert.equal(footerCredit({}), null);
  assert.equal(footerCredit({ FOOTER_TEXT: "  " }), null);
  assert.deepEqual(footerCredit({ FOOTER_TEXT: "某公司" }), { text: "某公司", url: null });
  assert.deepEqual(footerCredit({ FOOTER_TEXT: "某公司", FOOTER_URL: "https://example.com/" }), { text: "某公司", url: "https://example.com/" });
  assert.deepEqual(footerCredit({ FOOTER_URL: "https://example.com/a" }), { text: "example.com", url: "https://example.com/a" });
  for (const bad of ["javascript:alert(1)", "//example.com", "example.com", "data:text/html,x", "https://"]) {
    assert.equal(footerCredit({ FOOTER_TEXT: "x", FOOTER_URL: bad }).url, null, bad);
  }
});
