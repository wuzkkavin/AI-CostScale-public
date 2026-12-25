// 外框：閘道錯誤的白話說法、信箱遮罩、設定頁不送出內部資訊、修正步驟分兩種安裝、404、舊網址、必填與選填。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installHooks } from "./ts-hooks.mjs";

globalThis.__h = h;
globalThis.__FakePool = class {
  on() {}
  async query() {
    throw new Error("這個測試不查資料庫");
  }
};
const link = "export default (p) => globalThis.__h('a', p);";
const ui = new URL("../components/ui/index.tsx", import.meta.url).href;
installHooks({
  fakePg: true,
  stubs: {
    "next/link": link,
    "next/image": "export default ({ priority, ...p }) => globalThis.__h('img', p);",
    "next/navigation": "export const redirect = () => {}; export const usePathname = () => '/'; export const useRouter = () => ({ refresh() {} }); export const useSearchParams = () => new URLSearchParams();",
    "@/auth": "export const signIn = () => {}; export const signOut = () => {}; export const auth = async () => null;",
    "next-auth": "export class AuthError extends Error {}",
  },
});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/components/ui") return { url: ui, shortCircuit: true };
    if (spec.endsWith(".css")) return { url: "data:text/javascript,", shortCircuit: true };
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
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// ── 閘道狀態 ──
async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
let n = 0;
/** 每次重新載入模組：網址是在載入時從環境變數讀的。 */
async function gatewayTexts(base) {
  process.env.LITELLM_BASE_URL = base;
  process.env.BRIDGE_HEALTH_URL = `${base}/health`;
  process.env.LITELLM_MASTER_KEY = "test-only";
  const logs = [];
  const warn = console.warn;
  console.warn = (...a) => logs.push(a.map(String).join(" "));
  try {
    const { readGateway } = await import(`../lib/keys.ts?${++n}`);
    const { getRoutingInfo, getBridgeStatus } = await import(`../lib/routing.ts?${n}`);
    const { getBigScreenData } = await import(`../lib/bigscreen.ts?${n}`);
    const [a, b, c, d] = await Promise.all([readGateway(), getRoutingInfo(), getBridgeStatus(), getBigScreenData()]);
    return { shown: [a.error, b.error, c.error, d.gateway.detail], logs: logs.join("\n") };
  } finally {
    console.warn = warn;
  }
}

test("閘道連不上、回應異常各有白話說法，英文原文只進伺服器紀錄", async () => {
  const down = await gatewayTexts("http://127.0.0.1:1");
  const saved = "。原始錯誤寫在儀表板的執行紀錄裡。";
  assert.deepEqual(down.shown, [`閘道連不上${saved}`, `閘道連不上${saved}`, `橋接連不上${saved}`, "連不上"]);
  assert.match(down.logs, /fetch failed/);

  const broken = await withServer((q, r) => { r.statusCode = 502; r.end("Bad Gateway"); }, gatewayTexts);
  assert.deepEqual(broken.shown, ["閘道回應異常（HTTP 502）。", "閘道回應異常（HTTP 502）。", "橋接回應異常（HTTP 502）。", "回應異常（HTTP 502）"]);

  const html = await withServer((q, r) => r.end("<html>別的服務</html>"), gatewayTexts);
  for (const s of html.shown) assert.match(s, /^(閘道|橋接)?回應異常/);
  for (const s of html.shown) assert.doesNotMatch(s, /Unexpected|token|JSON/i);
});

test("管理金鑰的閘道錯誤：不帶內部位址與英文原文，辨認用的字樣與狀態碼不變", async () => {
  const { friendlyError } = await import("../lib/apps-view.ts");
  const call = async (base) => {
    process.env.LITELLM_BASE_URL = base;
    const logs = [], warn = console.warn;
    console.warn = (...a) => logs.push(a.map(String).join(" "));
    try {
      const { deleteVirtualKey, listGatewayModelNames } = await import(`../lib/litellm.ts?${++n}`);
      const errs = [];
      for (const f of [() => deleteVirtualKey("hash"), () => listGatewayModelNames()]) await f().catch((e) => errs.push(e));
      return { errs, logs: logs.join("\n") };
    } finally { console.warn = warn; }
  };
  const down = await call("http://127.0.0.1:1");
  assert.equal(down.errs.length, 2);
  for (const e of down.errs) {
    assert.doesNotMatch(e.message, /127\.0|http|fetch|failed/);
    assert.equal(e.status, null);
    assert.match(friendlyError(e.message), /^現在連不上閘道/);
  }
  assert.match(down.logs, /fetch failed/);

  const reply = (status, body) => withServer((q, r) => { r.statusCode = status; r.end(body); }, call);
  const refused = await reply(400, '{"error":{"message":"Key with alias \'x\' already exists. db at 10.1.2.3:5432, key sk-abcdef123456"}}');
  for (const e of refused.errs) {
    assert.match(e.message, /^閘道回應錯誤（400）：.*already exists/);
    assert.doesNotMatch(e.message, /10\.1\.2\.3|sk-abc/);
    assert.match(friendlyError(e.message), /請換一個名稱/);
  }
  assert.equal(refused.errs[0].status, 400);
  assert.match(friendlyError((await reply(404, '{"error":{"message":"Key not found."}}')).errs[0].message), /找不到這個軟體的金鑰/);
  for (const e of (await reply(200, "<html>")).errs) assert.match(e.message, /^閘道的回應看不懂：回應異常$/);
});

test("逾時有自己的說法", async () => {
  const { connectProblem } = await import("../lib/connect-problem.ts");
  const err = await withServer(() => {}, (base) => fetch(base, { signal: AbortSignal.timeout(50) }).catch((e) => e));
  assert.equal(connectProblem(err), "逾時，沒有回應");
  assert.equal(connectProblem(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } })), "逾時，沒有回應");
  assert.equal(connectProblem("x"), "連不上");
});

// ── 設定頁 ──
const facts = {
  settings: {}, fx: null, budgets: null, hardLimits: null, creditWarnings: [{ label: "主帳號", warnBelowTwd: 12345, enabled: true }],
  freeQuotas: null, modelExpiryDays: 10, recipients: ["first.person@example.com", "bo@example.org"], mailReady: true,
  dashboardUrl: null, gatewayUrl: null, installDir: "/srv/secret-place", passwordLogin: false, googleLogin: true, footer: null, spikeDefaults: { multiplier: 3, minUsd: 0.5 },
};
const env = {
  AUTH_ALLOWED_EMAILS: "first.person@example.com, someone-else@example.net",
  LITELLM_BASE_URL: "http://inner-gateway:4000",
  BRIDGE_HEALTH_URL: "http://10.9.8.7:8788/health",
  LITELLM_CONFIG_PATH: "/inside/config.yaml",
  UPSTREAM_KEY_SPOOL: "/inside/spool",
};

test("設定總覽：信箱逐一列出但遮住，內部位址與資料夾只說有沒有設定", async () => {
  const { buildSettingsOverview } = await import("../lib/settings-overview.ts");
  const groups = buildSettingsOverview(facts, env);
  const out = JSON.stringify(groups);
  assert.doesNotMatch(out, /first\.person|someone-else|bo@|inner-gateway|10\.9\.8\.7|\/inside\/|secret-place/);
  const find = (g, name) => g.flatMap((x) => x.items).find((i) => i.name === name);
  assert.deepEqual(find(groups, "提醒信的收件人").list, ["fi***@example.com", "b***@example.org"]);
  assert.deepEqual(find(groups, "可以登入的信箱").list, ["fi***@example.com", "so***@example.net"]);
  const inner = ["閘道的內部位址", "閘道設定檔的位置", "供應商金鑰的暫存資料夾", "訂閱橋接的檢查網址"];
  for (const name of inner) assert.equal(find(groups, name).value, "已設定", name);
  const empty = buildSettingsOverview({ ...facts, recipients: [], installDir: null }, {});
  for (const name of inner) assert.equal(find(empty, name).value, "用預設值", name);
  assert.equal(find(empty, "提醒信的收件人").value, "還沒設定");
  assert.equal(find(groups, "贈金警示線").value, "主帳號 NT$12,345");
});

test("設定頁畫出來的 HTML 沒有完整信箱、內部位址、安裝資料夾", async () => {
  Object.assign(process.env, env, { ALERT_EMAIL_TO: "bo@example.org", COSTSCALE_INSTALL_DIR: "/srv/secret-place" });
  const { default: SettingsPage } = await import("../app/(app)/settings/page.tsx");
  const errors = console.error, warns = console.warn;
  console.error = console.warn = () => {};
  const html = renderToStaticMarkup(await SettingsPage()).replaceAll("<!-- -->", "");
  console.error = errors; console.warn = warns;
  assert.doesNotMatch(html, /first\.person|someone-else|bo@|inner-gateway|10\.9\.8\.7|\/inside\/|secret-place/);
  assert.match(html, /b\*\*\*@example\.org/);
  assert.match(html, /so\*\*\*@example\.net/);
});

// ── 修正步驟 ──
test("怎麼修：一般安裝與用到 docker-compose.vps.yml 的主機分開，資料夾先講，指令可以單獨複製", async () => {
  const { buildSecurityWarnings } = await import("../lib/security-warnings.ts");
  for (const dir of [null, "/srv/cost scale"]) {
    const list = buildSecurityWarnings({ authDisabled: true, masterKeyTemplate: true, dbPasswordTemplate: true }, dir);
    assert.equal(list.length, 3);
    for (const w of list) {
      const up = w.fix.flatMap((s) => s.commands ?? []).filter((c) => /docker compose .*up -d/.test(c.command));
      assert.equal(up.length, 2, w.id);
      assert.ok(!up[0].command.includes("vps") && /一般安裝/.test(up[0].label), w.id);
      assert.ok(up[1].command.includes("docker-compose.vps.yml") && /docker-compose\.vps\.yml/.test(up[1].label), w.id);
      const first = w.fix[0];
      assert.equal(first.commands[0].command, dir ? 'cd "/srv/cost scale"' : "cd 你的安裝資料夾", w.id);
      if (!dir) assert.match(first.text, /你的安裝資料夾.*換成/, w.id);
      assert.match(w.help, /^\/manual#/);
    }
    assert.equal(list[0].help, "/manual#login-fix");
  }
});

test("怎麼修：裝在自己電腦上時用設定工具，不出現主機的指令", async () => {
  const { buildSecurityWarnings } = await import("../lib/security-warnings.ts");
  const list = buildSecurityWarnings({ authDisabled: true, masterKeyTemplate: true, dbPasswordTemplate: true }, null, true);
  assert.equal(list.length, 3);
  for (const w of list) {
    const all = w.fix.map((s) => s.text + (s.commands ?? []).map((c) => c.command).join("")).join("");
    assert.doesNotMatch(all, /vps|\/opt\/|nano|登入安裝這套軟體的主機|--profile/, w.id);
    assert.match(all, /docker compose up -d/, w.id);
  }
  assert.match(JSON.stringify(list[0].fix), /docker-compose\.setup\.yml run --rm setup/);
  assert.match(JSON.stringify(list[1].fix), /docker-compose\.setup\.yml run --rm setup/);
});

test("登入頁：兩種安裝分開寫、提醒會鎖在外面，不寫出這台主機的安裝位置", async () => {
  Object.assign(process.env, { COSTSCALE_INSTALL_DIR: "/srv/secret-place", AUTH_SECRET: "" });
  const { default: LoginPage } = await import("../app/login/page.tsx");
  const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }));
  const t = text(html);
  assert.doesNotMatch(t, /secret-place|first\.person/);
  assert.doesNotMatch(html, /\/manual/);
  assert.doesNotMatch(t, /白名單/);
  assert.match(t, /docker compose --profile full up -d --no-deps dashboard/);
  assert.match(t, /docker compose -f docker-compose\.yml -f docker-compose\.vps\.yml --profile full up -d --no-deps dashboard/);
  assert.ok(t.indexOf("換成") < t.indexOf("cd 你的安裝資料夾"), "要替換的資料夾寫在指令前面");
  assert.match(t, /進不去.*AUTH_GOOGLE_ID.*AUTH_ALLOWED_EMAILS.*set-admin-password/s);
});

test("登入頁：帳號密碼、Google、都沒設定、裝在自己電腦上，各有各的畫面", async () => {
  const { default: LoginPage } = await import("../app/login/page.tsx");
  const { hashForTest } = await import("./admin-hash.mjs");
  const page = async (env, params = {}) => {
    const keys = ["AUTH_SECRET", "AUTH_ADMIN_USER", "AUTH_ADMIN_PASSWORD_HASH", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET", "COSTSCALE_MODE"];
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, { AUTH_SECRET: "0123456789abcdef0123456789abcdef" }, env);
    const warn = console.warn;
    console.warn = () => {};
    try {
      return text(renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) })));
    } finally {
      console.warn = warn;
    }
  };
  const admin = { AUTH_ADMIN_USER: "admin", AUTH_ADMIN_PASSWORD_HASH: hashForTest("only-for-tests-123") };
  const google = { AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "secret" };

  const pw = await page(admin);
  assert.match(pw, /帳號.*密碼.*登入/s);
  assert.doesNotMatch(pw, /Google|還沒有設定/);
  const g = await page(google);
  assert.match(g, /使用 Google 登入.*只有名單上的 Google 帳號能登入/s);
  assert.doesNotMatch(g, /密碼/);
  assert.match(await page({ ...admin, ...google }), /密碼.*或.*使用 Google 登入/s);

  const none = await page({});
  assert.match(none, /還沒有設定任何登入方式.*bash scripts\/set-admin-password\.sh/s);
  const local = await page({ COSTSCALE_MODE: "local" });
  assert.match(local, /還沒有設定任何登入方式.*docker-compose\.setup\.yml run --rm setup.*docker compose up -d dashboard/s);
  assert.doesNotMatch(local, /set-admin-password|vps/);
  assert.match(await page({ COSTSCALE_MODE: "local", AUTH_SECRET: "change-me-x" }), /AUTH_SECRET 還沒設好.*檢查並補齊/s);

  assert.match(await page(admin, { error: "CredentialsSignin", code: "invalid" }), /帳號或密碼不正確/);
  assert.match(await page(admin, { error: "CredentialsSignin", code: "locked_14" }), /請等 14 分鐘/);
  assert.doesNotMatch(await page(admin, { error: "CredentialsSignin", code: "<b>x</b>" }), /<b>|x<\/b>/);
});

// ── 其他 ──
test("404 是中文，有回總覽的按鈕，不提路徑與程式名詞", async () => {
  const { default: NotFound } = await import("../app/not-found.tsx");
  const html = renderToStaticMarkup(h(NotFound));
  assert.match(html, /<h1[^>]*>找不到這一頁<\/h1>/);
  assert.match(html, /<a[^>]*href="\/"[^>]*>回總覽<\/a>/);
  assert.doesNotMatch(text(html).replace("AI CostScale", ""), /[A-Za-z]{3,}/);
});

test("舊網址 /routing 直接到通道狀態那一段，其餘不變，都維持暫時轉址", async () => {
  const { default: config } = await import("../next.config.ts");
  const map = Object.fromEntries((await config.redirects()).map((r) => [r.source, r.destination]));
  assert.deepEqual(map, {
    "/channels": "/usage", "/routing": "/usage?view=status", "/telemetry": "/usage",
    "/requests": "/usage/requests", "/billing": "/usage/billing",
  });
  assert.ok((await config.redirects()).every((r) => r.permanent === false));
  const { parseUsageView } = await import("../lib/usage-view.ts");
  assert.equal(parseUsageView("status"), "status");
});

test("（選填）與（必填）用同一個樣式", async () => {
  const { Field } = await import("../components/ui/Field.tsx");
  const html = (p) => renderToStaticMarkup(h(Field, p, h("input")));
  assert.match(html({ label: "名稱", required: true }), />名稱<span class="ui-required">（必填）<\/span>/);
  assert.match(html({ label: "名稱（選填）" }), />名稱<span class="ui-required">（選填）<\/span>/);
  assert.match(html({ label: "名稱" }), />名稱<\/label>/);
});

test("待處理事項：手機那一行寫出件數與最嚴重那件，讀不到也要說", async () => {
  const { foldText } = await import("../lib/todo.ts");
  const item = (level, tag) => ({ level, tag });
  assert.deepEqual(foldText([item("security", "登入檢查已關閉"), item("warn", "x")], 0), { count: "待處理 2 件", severe: "嚴重：登入檢查已關閉", unread: null });
  assert.equal(foldText([item("over", "預算超標")], 0).severe, "嚴重：預算超標");
  assert.deepEqual(foldText([item("warn", "即將到期")], 1), { count: "待處理 1 件", severe: null, unread: "有提醒讀不到" });
  assert.deepEqual(foldText([], 2), { count: null, severe: null, unread: "有提醒讀不到" });
});

test("鍵盤第一站是「跳到內容」，連到 main", () => {
  const src = read("../components/AppShell.tsx");
  assert.match(src, /<UiProvider>\s*<a className="skip-link" href="#content">\s*跳到內容\s*<\/a>/);
  assert.match(src, /<main id="content" tabIndex=\{-1\}>/);
});

test("讀不到的標題：中文和英文、數字之間自動補空格，已經有的不重複補", async () => {
  const { DataState } = await import("../components/ui/DataState.tsx");
  const title = (what) => renderToStaticMarkup(h(DataState, { kind: "error", what })).match(/ui-state-title">([^<]*)</)[1];
  assert.equal(title("token 用量"), "暫時讀不到 token 用量");
  assert.equal(title(" GCP 帳單"), "暫時讀不到 GCP 帳單");
  assert.equal(title("每百萬token的成本"), "暫時讀不到每百萬 token 的成本");
  assert.equal(title("近 24小時的呼叫"), "暫時讀不到近 24 小時的呼叫");
  assert.equal(title("預算"), "暫時讀不到預算");
  assert.equal(title(undefined), "暫時讀不到資料");
  assert.match(renderToStaticMarkup(h(DataState, { kind: "loading", what: "token 用量" })), /正在讀取 token 用量…/);
});

test("install.sh 等著看到的字，登入頁真的會寫", () => {
  const page = read("../app/login/page.tsx");
  const sh = read("../../scripts/install.sh");
  for (const words of ["還沒有設定任何登入方式", "AUTH_SECRET 還沒設好"]) {
    assert.ok(page.includes(words) && sh.includes(words), words);
  }
});
