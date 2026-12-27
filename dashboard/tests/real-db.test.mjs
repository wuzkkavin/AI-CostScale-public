// 要靠真的 PostgreSQL 才驗得出來的查詢：假資料庫不執行 SQL，條件寫錯也不會失敗。
// 設定 TEST_DATABASE_URL（PostgreSQL 16，帳號要能建立資料庫）才跑，沒設定就顯示略過；CI 一定要跑。
//   docker run --rm -d --name costscale-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55442:5432 postgres:16-alpine
//   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55442/postgres node --test tests/real-db.test.mjs
// 每次自己建一個新的資料庫，結束就刪掉，不碰既有的資料庫。閘道是假的，不送出任何網路請求。
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installHooks } from "./ts-hooks.mjs";

const server = process.env.TEST_DATABASE_URL;

if (!server) {
  test("真的 PostgreSQL 測試", { skip: process.env.CI ? false : "沒有設定 TEST_DATABASE_URL" }, () => {
    assert.fail("CI 沒有設定 TEST_DATABASE_URL，這些測試沒有跑到");
  });
} else {
  const { default: pg } = await import("pg");
  const name = `costscale_sqltest_${process.pid}_${Date.now()}`;
  const url = new URL(server);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  process.env.LITELLM_BASE_URL = "http://gateway.invalid";
  process.env.LITELLM_MASTER_KEY = "test-master";
  const configDir = mkdtempSync(path.join(tmpdir(), "real-db-"));
  const configFile = path.join(configDir, "config.yaml");
  writeFileSync(configFile, "model_list: []\n");
  process.env.LITELLM_CONFIG_PATH = configFile;
  console.warn = () => {};

  installHooks({
    stubs: {
      "next/server":
        "export class NextRequest {} export class NextResponse extends Response { static json(b, i) { return Response.json(b, i); } }",
      "@/lib/auth-guard": "export async function requireSession() { return null; }",
    },
  });

  // 載入都要放在第一個測試之前：中間有 await 的話，只跑其中幾個測試時會提早收尾
  const db = await import("../lib/db.ts");
  const { issueTiming } = await import("../lib/issue-key.ts");
  const rotate = await import("../app/api/apps/[id]/rotate-key/route.ts");
  const apps = await import("../app/api/apps/route.ts");
  const appRoute = await import("../app/api/apps/[id]/route.ts");
  const limitRoute = await import("../app/api/apps/[id]/hard-limit/route.ts");
  const modelsRoute = await import("../app/api/apps/[id]/models/route.ts");
  const subsRoute = await import("../app/api/app-subscriptions/route.ts");
  const resyncRoute = await import("../app/api/app-subscriptions/resync/route.ts");

  /** 測試自己用的連線，跟程式的連線池分開。 */
  let sql;
  const q = async (text, params) => (await sql.query(text, params)).rows;
  const admin = async (text) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    await client.query(text).finally(() => client.end());
  };

  before(async () => {
    await admin(`CREATE DATABASE ${name}`);
    sql = new pg.Pool({ connectionString: url.href });
    const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r", "");
    // 開頭是 psql 專用的指令與庫名檢查，從第一個建表開始
    const gatewayTables = read("../../scripts/dev/litellm-tables.sql");
    await sql.query(gatewayTables.slice(gatewayTables.indexOf("CREATE TABLE")));
    for (const f of readdirSync(new URL("../../db/init/", import.meta.url)).filter((x) => x.endsWith(".sql")).sort()) {
      await sql.query(read(`../../db/init/${f}`));
    }
    // 測試用的時鐘：蓋掉 now() 與 clock_timestamp()，advance() 可以把整個資料庫的時間往後撥
    await sql.query(`
      CREATE SCHEMA fake;
      CREATE TABLE fake.clock (shift interval NOT NULL);
      INSERT INTO fake.clock VALUES ('0');
      CREATE FUNCTION fake.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE
        AS 'SELECT pg_catalog.clock_timestamp() + shift FROM fake.clock';
      CREATE FUNCTION fake.now() RETURNS timestamptz LANGUAGE sql VOLATILE
        AS 'SELECT pg_catalog.now() + shift FROM fake.clock';
      ALTER DATABASE ${name} SET search_path = fake, pg_catalog, public;`);
    await sql.end();
    sql = new pg.Pool({ connectionString: url.href });
    sql.on("error", () => {});
  });
  after(async () => {
    rmSync(configDir, { recursive: true, force: true });
    await db.getPool().end();
    await db.getLockPool().end();
    await sql.end();
    await admin(`DROP DATABASE ${name}`);
  });
  beforeEach(async () => {
    await q(`TRUNCATE costscale.apps, "LiteLLM_SpendLogs", "LiteLLM_VerificationToken" CASCADE`);
    await q(`UPDATE fake.clock SET shift = '0'`);
    hooks = {};
  });
  const advance = (by) => q(`UPDATE fake.clock SET shift = shift + $1::interval`, [by]);

  issueTiming.waitsMs = [0, 20, 20];

  const addKey = (token, { alias = token, spend = 0, metadata = {}, lastActive = null } = {}) =>
    q(
      `INSERT INTO "LiteLLM_VerificationToken" (token, key_alias, spend, metadata, last_active, models)
       VALUES ($1, $2, $3, $4, $5, '{gemini-x}')`,
      [token, alias, spend, metadata, lastActive]
    );
  const addLog = (id, { key = "k", model = "m", spend = 1, at = "2026-12-10 00:00", tokens = 0 } = {}) =>
    q(
      `INSERT INTO "LiteLLM_SpendLogs" (request_id, call_type, api_key, model, spend, total_tokens, "startTime", "endTime")
       VALUES ($1, 'x', $2, $3, $4, $5, $6, $6)`,
      [id, key, model, spend, tokens, at]
    );
  const addApp = async (appName, vkey, retired = [], status = "active") =>
    (await q(`INSERT INTO costscale.apps (name, vkey_id, retired_vkey_ids, status) VALUES ($1, $2, $3, $4) RETURNING id`, [appName, vkey, retired, status]))[0].id;
  const appRow = async (id) => (await q(`SELECT vkey_id, retired_vkey_ids FROM costscale.apps WHERE id = $1`, [id]))[0];
  const tokens = async () => (await q(`SELECT token FROM "LiteLLM_VerificationToken" ORDER BY token`)).map((r) => r.token);

  // ── 用量摘要 ──
  const MONTH = [new Date("2026-11-30T16:00:00Z"), new Date("2026-12-31T16:00:00Z")];

  test("用量摘要：每天的分界是台北午夜，不是 UTC 午夜", async () => {
    await addLog("a", { at: "2026-12-10 15:59:59.999", spend: 1 });
    await addLog("b", { at: "2026-12-10 16:00:00", spend: 2 });
    await addLog("c", { at: "2026-12-11 15:59:59.999", spend: 4 });
    await addLog("月初第一刻", { at: "2026-11-30 16:00:00", spend: 8 });
    await addLog("前一個月", { at: "2026-11-30 15:59:59.999", spend: 100 });
    const { daily, totalSpend } = await db.getUsageSummary(...MONTH);
    assert.deepEqual(daily, [
      { date: "2026-12-01", spend: 8 },
      { date: "2026-12-10", spend: 1 },
      { date: "2026-12-11", spend: 6 },
    ]);
    assert.equal(totalSpend, 15);
  });

  test("走訂閱的用量：依金鑰與模型分，失敗的不算；電腦也有回報的同一批只算一次", async () => {
    await q("TRUNCATE costscale.cli_session_usage");
    const log = (id, model, total, out, at, { key = "k", status = "success" } = {}) =>
      q(
        `INSERT INTO "LiteLLM_SpendLogs" (request_id, call_type, api_key, model, model_group, spend, total_tokens, completion_tokens, status, "startTime", "endTime")
         VALUES ($1, 'x', $2, 'openai/' || $3, $3, 0, $4, $5, $6, $7::timestamp, $7::timestamp + interval '1 minute')`,
        [id, key, model, total, out, status, at]
      );
    const session = (id, source, total, out, at) =>
      q(
        `INSERT INTO costscale.cli_session_usage (source, session_id, started_at, last_event_at, total_tokens, output_tokens)
         VALUES ($1, $2, $3::timestamptz, $3::timestamptz, $4, $5)`,
        [source, id, at, total, out]
      );
    await log("圖一", "sub-imagegen", 1000, 50, "2026-12-10 01:00");
    await log("圖二", "sub-imagegen", 2000, 60, "2026-12-10 02:00", { key: "k2" });
    await log("圖三", "sub-imagegen", 0, 0, "2026-12-10 02:30", { status: "failure" });
    await log("克", "sub-claude-sonnet", 3000, 70, "2026-12-10 03:00");
    await log("沒回報", "sub-gemini", 4000, 80, "2026-12-10 04:00");
    await log("付費", "gemini-x", 5000, 90, "2026-12-10 05:00");
    await log("上個月", "sub-imagegen", 6000, 95, "2026-11-30 15:00");
    await session("a", "codex-cli", 1000, 50, "2026-12-10 01:01:20Z");
    await session("b", "codex-cli", 2000, 60, "2026-12-10 01:55Z");
    await session("c", "claude-code-local", 3000, 70, "2026-12-10 03:01Z");
    await session("數字相同但差半天", "codex-cli", 1000, 50, "2026-12-10 13:00Z");
    await session("產出不同", "codex-cli", 2000, 61, "2026-12-10 02:00Z");
    await session("付費模型不比對", "codex-cli", 5000, 90, "2026-12-10 05:00Z");

    const calls = await db.getSubscriptionCalls(...MONTH);
    assert.deepEqual(calls, [
      { apiKey: "k", model: "sub-gemini", calls: 1, tokens: 4000 },
      { apiKey: "k", model: "sub-claude-sonnet", calls: 1, tokens: 3000 },
      { apiKey: "k2", model: "sub-imagegen", calls: 1, tokens: 2000 },
      { apiKey: "k", model: "sub-imagegen", calls: 1, tokens: 1000 },
    ]);
    const overlap = await db.getCliGatewayOverlap(...MONTH);
    assert.deepEqual(overlap, { bySource: { "codex-cli": 3000, "claude-code-local": 3000 } });
    const { totalTokens } = await db.getUsageSummary(...MONTH);
    const t = db.combineAllSourceTokens(totalTokens, await db.getCliUsageSummary(...MONTH), overlap);
    assert.deepEqual([t.gateway, t.gatewayViaCli, t.claudeAll, t.codexAll, t.all], [15000, 6000, 0, 8000, 23000]);
    await q("TRUNCATE costscale.cli_session_usage");
  });

  test("每百萬 token 的單價：閘道那一列不算走訂閱的，沒有模型名稱的照算", async () => {
    await addLog("付費", { spend: 2, tokens: 1_000_000 });
    await addLog("訂閱", { spend: 0, tokens: 9_000_000 });
    await q(`UPDATE "LiteLLM_SpendLogs" SET model_group = 'sub-imagegen' WHERE request_id = '訂閱'`);
    // 沒有任何電腦用量時整張表是空的，要先放一筆。
    await q(`INSERT INTO costscale.cli_session_usage (source, session_id, started_at, last_event_at, total_tokens)
             VALUES ('codex-cli', 'a', '2026-12-10Z', '2026-12-11Z', 1)`);
    const { rows } = await db.getUnitEconomics(30);
    const gw = rows.find((r) => r.label === "閘道模型牌價（對照）");
    assert.deepEqual([gw.tokens, gw.twdPerMTok], [1_000_000, 60]);
    await q("TRUNCATE costscale.cli_session_usage");
  });

  test("用量摘要：花費是 NaN 的那一筆當 0，不會讓整個總數變成 NaN", async () => {
    await addLog("a", { spend: 3, tokens: 10 });
    await addLog("b", { spend: "NaN", tokens: 5 });
    await addLog("c", { spend: "NaN", tokens: 1, model: "只有 NaN", key: "k2" });
    const s = await db.getUsageSummary(...MONTH);
    assert.deepEqual([s.available, s.totalSpend, s.totalTokens], [true, 3, 16]);
    assert.deepEqual(s.byModel, [{ model: "m", spend: 3, tokens: 15 }, { model: "只有 NaN", spend: 0, tokens: 1 }]);
    assert.deepEqual(s.byApiKey, [{ apiKey: "k", spend: 3, tokens: 15 }, { apiKey: "k2", spend: 0, tokens: 1 }]);
    assert.deepEqual(s.daily, [{ date: "2026-12-10", spend: 3 }]);
  });

  test("用量摘要：沒有模型或金鑰名稱的，各自歸到同一列", async () => {
    await addLog("a", { model: "", key: "", spend: 1 });
    await addLog("b", { model: "", key: "", spend: 2 });
    const s = await db.getUsageSummary(...MONTH);
    assert.deepEqual([s.byModel, s.byApiKey], [[{ model: "(未知模型)", spend: 3, tokens: 0 }], [{ apiKey: "(未知金鑰)", spend: 3, tokens: 0 }]]);
  });

  // ── 占名金鑰的事實 ──
  test("占名金鑰的事實：每一項都從資料庫讀對", async () => {
    await addKey("乾淨", { metadata: { costscale_issue_id: "i" } });
    await addKey("用過", { lastActive: "2026-12-01" });
    await addKey("有紀錄", { spend: 0.5 });
    await addKey("現行");
    await addKey("舊的");
    await addLog("a", { key: "有紀錄" });
    await addApp("甲", "現行", ["更舊的", "舊的"]);
    const facts = await db.readKeyFacts(sql, ["乾淨", "用過", "有紀錄", "現行", "舊的", "不存在"]);
    const by = Object.fromEntries(facts.map((f) => [f.token, [f.active, f.hasLogs, f.owned, f.spend]]));
    assert.deepEqual(by, {
      乾淨: [false, false, false, 0],
      用過: [true, false, false, 0],
      有紀錄: [false, true, false, 0.5],
      現行: [false, false, true, 0],
      舊的: [false, false, true, 0],
    });
    assert.deepEqual(facts.find((f) => f.token === "乾淨").metadata, { costscale_issue_id: "i" });
    const now = Date.parse(await db.readDbTime());
    assert.ok(Math.abs(now - facts[0].dbNow) < 60_000, "簽發時間與比對用的是同一個時鐘");
  });

  // ── 寫入金鑰的條件 ──
  const save = async (...args) => db.retireAppVkey(...args, await db.readDbTime(), await db.readKeySettings(sql, args[0]));
  const NOT_WRITTEN = { app: null, failed: false };

  test("寫入新金鑰：資料庫仍指著一開始讀到的那把才寫（含 null），改過名或封存的不寫", async () => {
    const id = await addApp("甲", "舊");
    assert.deepEqual(await save(id, "甲", "別的", "新"), NOT_WRITTEN);
    assert.deepEqual(await save(id, "甲", null, "新"), NOT_WRITTEN);
    assert.deepEqual(await save(id, "改名前", "舊", "新"), NOT_WRITTEN);
    assert.deepEqual(await appRow(id), { vkey_id: "舊", retired_vkey_ids: [] });
    assert.equal((await save(id, "甲", "舊", "新")).app.vkey_id, "新");
    assert.deepEqual(await appRow(id), { vkey_id: "新", retired_vkey_ids: ["舊"] });

    const none = await addApp("乙", null);
    assert.equal((await save(none, "乙", null, "第一把")).app.vkey_id, "第一把");
    assert.deepEqual(await save(none, "乙", null, "第二把"), NOT_WRITTEN);
    assert.deepEqual(await appRow(none), { vkey_id: "第一把", retired_vkey_ids: [] });

    const archived = await addApp("丙", "舊", [], "archived");
    assert.deepEqual(await save(archived, "丙", "舊", "新"), NOT_WRITTEN);
  });

  test("寫入新金鑰：發出來滿兩分鐘的不准寫，等鎖的時間也算進去", async () => {
    const id = await addApp("甲", "舊");
    const issuedAt = await db.readDbTime();
    await advance("119 seconds");
    const same = await db.readKeySettings(sql, id);
    assert.equal((await db.retireAppVkey(id, "甲", "舊", "新", issuedAt, same)).app.vkey_id, "新");
    await advance("1 second");
    assert.deepEqual(await db.retireAppVkey(id, "甲", "新", "更新", issuedAt, same), { ...NOT_WRITTEN, notSaved: "expired" });
    assert.equal(await db.createApp({ name: "乙", vkeyId: "k", issuedAt }), "expired");

    const fresh = await db.readDbTime();
    const free = await holdLock("甲");
    const waiting = db.retireAppVkey(id, "甲", "新", "更新", fresh, same);
    await waitForLock();
    await advance("2 minutes");
    await free();
    assert.equal((await waiting).notSaved, "expired");
    assert.equal((await appRow(id)).vkey_id, "新");
  });

  test("取消寫入：只在資料庫還指著那把新金鑰時才改回去", async () => {
    const id = await addApp("甲", "舊", ["更舊的"]);
    await save(id, "甲", "舊", "新");
    assert.equal(await db.undoRetireAppVkey(id, "甲", "舊", "別的"), false);
    assert.equal(await db.undoRetireAppVkey(id, "甲", "舊", "新"), true);
    assert.deepEqual(await appRow(id), { vkey_id: "舊", retired_vkey_ids: ["更舊的"] });
    const none = await addApp("乙", null);
    await save(none, "乙", null, "新");
    assert.equal(await db.undoRetireAppVkey(none, "乙", null, "新"), true);
    assert.deepEqual(await appRow(none), { vkey_id: null, retired_vkey_ids: [] });
    const archived = await addApp("丙", "新", ["舊"], "archived");
    assert.equal(await db.undoRetireAppVkey(archived, "丙", "舊", "新"), false);
  });

  // ── 兩個人同時按 ──
  let hooks = {};
  let seq = 0;

  /** 假閘道：金鑰寫在同一個測試庫裡，跟真的閘道一樣。hooks 可以讓某一步停下來等。 */
  const MODELS = ["gemini-x", "gemini-y", "groq-z", "sub-claude"];
  const refuse = (message) => Response.json({ error: message }, { status: 400 });
  globalThis.fetch = async (target, init = {}) => {
    const path = new URL(String(target)).pathname;
    const body = init.body ? JSON.parse(init.body) : {};
    if (path === "/model/info") return Response.json({ data: MODELS.map((model_name) => ({ model_name })) });
    if (path.startsWith("/key/")) await hooks.any?.(path, body);
    if (path === "/key/generate") {
      if ((await q(`SELECT 1 FROM "LiteLLM_VerificationToken" WHERE key_alias = $1`, [body.key_alias])).length) return refuse("already exists");
      const token = `tok-new${++seq}`;
      await q(
        `INSERT INTO "LiteLLM_VerificationToken" (token, key_alias, models, aliases, metadata, spend, max_budget, budget_duration, budget_reset_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '2027-01-01')`,
        [token, body.key_alias, body.models, body.aliases ?? {}, body.metadata, body.spend ?? 0, body.max_budget ?? null, body.budget_duration ?? null]
      );
      await hooks.generated?.(token);
      return Response.json({ key: `sk-${token}`, token });
    }
    if (path === "/key/delete") {
      await hooks.deleting?.(body.keys);
      if (hooks.late?.(body.keys)) throw new Error("逾時");
      await q(`DELETE FROM "LiteLLM_VerificationToken" WHERE token = ANY($1)`, [body.keys]);
      return Response.json({ ok: true });
    }
    if (path === "/key/update" && body.key_alias) {
      if ((await q(`SELECT 1 FROM "LiteLLM_VerificationToken" WHERE key_alias = $1 AND token <> $2`, [body.key_alias, body.key])).length) return refuse("already exists");
      const { rowCount } = await sql.query(`UPDATE "LiteLLM_VerificationToken" SET key_alias = $1 WHERE token = $2`, [body.key_alias, body.key]);
      return rowCount ? Response.json({ ok: true }) : refuse("Key not found");
    }
    if (path === "/key/update") {
      const fields = Object.keys(body).filter((k) => ["models", "aliases", "max_budget", "budget_duration", "spend"].includes(k));
      const { rowCount } = await sql.query(
        `UPDATE "LiteLLM_VerificationToken" SET budget_reset_at = '2027-01-01', ${fields.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE token = $1`,
        [body.key, ...fields.map((k) => body[k])]
      );
      return rowCount ? Response.json({ ok: true }) : refuse("Key not found");
    }
    return Response.json({ ok: true });
  };

  const reply = async (res) => ({ status: res.status, ...(await res.json()) });
  const post = async (id, body) => reply(await rotate.POST(new Request("http://t.local", { method: "POST", body: body && JSON.stringify(body) }), { params: Promise.resolve({ id: String(id) }) }));
  const create = async (appName) => reply(await apps.POST(new Request("http://t.local", { method: "POST", body: JSON.stringify({ name: appName }) })));
  const signal = () => {
    let fire;
    const done = new Promise((resolve) => { fire = resolve; });
    return { done, fire };
  };
  /** 等到有 n 個人在排名稱鎖。沒有鎖的話等不到，2 秒後照樣繼續，讓後面的檢查抓到。 */
  const waitForLock = async (n = 1) => {
    for (let i = 0; i < 200; i++) {
      if (Number((await q(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`))[0].n) >= n) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  /** 占住某個名稱的鎖，回傳放開用的函式。 */
  const holdLock = async (appName) => {
    const client = await sql.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`costscale-key:${appName}`]);
    return async () => { await client.query("COMMIT"); client.release(); };
  };
  const locksHeld = async () => Number((await q(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`))[0].n);
  const patch = async (id, body) => reply(await appRoute.PATCH(new Request("http://t.local", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(id) }) }));
  const put = async (route, id, body) => reply(await route.PUT(new Request("http://t.local", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(id) }) }));
  const setLimit = (id, usd) => put(limitRoute, id, { usd });
  const setModels = (id, allowed) => put(modelsRoute, id, { allowed, defaultModel: null });
  const setSubs = async (appId, subs) => reply(await subsRoute.POST(new Request("http://t.local", { method: "POST", body: JSON.stringify({ appId, subs }) })));
  const resync = async () => reply(await resyncRoute.POST());
  /** 這個軟體現在的金鑰在閘道上的設定。 */
  const keyNow = async (id) =>
    (await q(`SELECT t.models, t.max_budget FROM costscale.apps a JOIN "LiteLLM_VerificationToken" t ON t.token = a.vkey_id WHERE a.id = $1`, [id]))[0];
  const archive = (id) => patch(id, { status: "archived" });
  const statusOf = async (id) => (await q(`SELECT status FROM costscale.apps WHERE id = $1`, [id]))[0].status;

  /** 不論誰先誰後：說成功的那把要能用；資料庫指著的一定存在；都沒成功時舊金鑰還在。 */
  async function checkOutcome(id, results, old) {
    const { vkey_id } = await appRow(id);
    const alive = await tokens();
    for (const r of results.filter((x) => x.status < 300)) assert.equal(r.key, `sk-${vkey_id}`, "說成功就要是資料庫指著的那一把");
    if (vkey_id !== null) assert.ok(alive.includes(vkey_id), `資料庫指著的 ${vkey_id} 要存在，現有 ${alive}`);
    if (!results.some((r) => r.status < 300)) assert.equal(vkey_id, old);
    for (const r of results) assert.ok([200, 201, 409, 503].includes(r.status), JSON.stringify(r));
  }

  for (const old of ["tok-old", null]) {
    const label = old ? "有舊金鑰" : "沒有舊金鑰";

    test(`兩人同時重新簽發（${label}）：後按的正在清掉先按的那把時，先按的才寫進資料庫`, async () => {
      if (old) await addKey(old, { alias: "甲" });
      const id = await addApp("甲", old);
      const issued = signal();
      const resume = signal();
      hooks.generated = async () => {
        hooks.generated = null;
        await advance("10 minutes"); // 卡住超過兩分鐘，看起來就像沒人要的
        issued.fire();
        await resume.done;
      };
      hooks.deleting = async () => {
        hooks.deleting = null;
        resume.fire();
        await waitForLock();
      };
      const first = post(id);
      await issued.done;
      const second = post(id);
      await checkOutcome(id, await Promise.all([first, second]), old);
      assert.equal((await post(id)).status, 200, "之後再按一次會成功");
    });

    test(`兩人同時重新簽發（${label}）：資料庫卡住很久，恢復後先按的不准寫入`, async () => {
      if (old) await addKey(old, { alias: "甲" });
      const id = await addApp("甲", old);
      const free = await holdLock("甲");
      hooks.generated = async () => {
        hooks.generated = null;
        await advance("10 minutes");
      };
      const first = post(id);
      await waitForLock(1);
      const second = post(id);
      await waitForLock(2);
      await free();
      const results = await Promise.all([first, second]);
      assert.equal(results[0].status, 409);
      assert.match(results[0].error, /這次處理太久/);
      await checkOutcome(id, results, old);
    });

    test(`清理時閘道逾時、之後才真的刪掉（${label}）：被清的那一次不會說成功`, async () => {
      if (old) await addKey(old, { alias: "甲" });
      const id = await addApp("甲", old);
      const issued = signal();
      const resume = signal();
      hooks.generated = async () => {
        hooks.generated = null;
        await advance("10 minutes");
        issued.fire();
        await resume.done;
      };
      let pending;
      hooks.late = (list) => { hooks.late = null; pending = list; return true; };
      const first = post(id);
      await issued.done;
      const second = await post(id);
      assert.equal(second.status, 409);
      assert.match(second.error, /閘道沒有正常回應，所以先停在這裡/);
      resume.fire();
      const results = [await first, second];
      await q(`DELETE FROM "LiteLLM_VerificationToken" WHERE token = ANY($1)`, [pending]); // 閘道現在才處理完
      assert.equal(results[0].status, 409);
      await checkOutcome(id, results, old);
      if (old) assert.deepEqual(await tokens(), [old]);
      assert.equal((await post(id)).status, 200, "之後再按一次會成功");
    });
  }

  test("兩人同時重新簽發，沒有卡住：後按的請他等兩分鐘，先按的成功", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    const issued = signal();
    const resume = signal();
    hooks.generated = async () => { issued.fire(); await resume.done; };
    const first = post(id);
    await issued.done;
    const second = await post(id);
    assert.equal(second.status, 409);
    assert.match(second.error, /請等兩分鐘/);
    resume.fire();
    assert.equal((await first).status, 200);
    await checkOutcome(id, [await first], "tok-old");
  });

  test("兩人同時新增同名軟體，先按的那把被當成沒人要的清掉：不會說成功卻拿到不能用的金鑰", async () => {
    const issued = signal();
    const resume = signal();
    hooks.generated = async () => {
      hooks.generated = null;
      await advance("10 minutes");
      issued.fire();
      await resume.done;
    };
    hooks.deleting = async () => {
      hooks.deleting = null;
      resume.fire();
      await waitForLock();
    };
    const first = create("新軟體");
    await issued.done;
    const results = await Promise.all([first, create("新軟體")]);
    const [row] = await q(`SELECT id FROM costscale.apps`);
    if (row) await checkOutcome(row.id, results, null);
    else assert.deepEqual([results.every((r) => r.status >= 400), await tokens()], [true, []]);
    if (!row) assert.equal((await create("新軟體")).status, 201, "之後再按一次會成功");
  });

  // ── 封存 ──
  /** 說封存成功的話，名下不可以有任何有效金鑰；沒成功的話，狀態要還是使用中。 */
  async function checkArchived(id, result) {
    assert.equal(await statusOf(id), result.status === 200 ? "archived" : "active");
    if (result.status === 200) assert.deepEqual(await tokens(), []);
  }

  test("封存：現行的、以前沒撤掉的、發了沒存進去的都停用；別的軟體與別人的金鑰不動", async () => {
    await addKey("現行", { alias: "甲" });
    await addKey("沒撤掉的");
    await addKey("沒存進去的", { metadata: { app: "甲", costscale_issue_id: "i", costscale_issued_at: "2026-01-01T00:00:00Z" } });
    await addKey("別人的", { metadata: { app: "甲乙" } });
    await addKey("乙在用", { metadata: { app: "甲" } });
    await addKey("乙換掉的", { metadata: { app: "甲" } });
    await addApp("乙", "乙在用", ["乙換掉的"]);
    const id = await addApp("甲", "現行", ["早就不在的", "沒撤掉的"]);
    assert.equal((await archive(id)).status, 200);
    assert.equal(await statusOf(id), "archived");
    assert.deepEqual(await tokens(), ["乙在用", "乙換掉的", "別人的"].sort());
    assert.equal((await archive(id)).status, 200, "再封存一次也沒事");
    assert.equal((await patch(id, { status: "active" })).status, 400);
  });

  test("封存對重新簽發：新金鑰發出來還沒存好時封存，請他等；重新簽發照常完成", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    const issued = signal();
    const resume = signal();
    hooks.generated = async () => { issued.fire(); await resume.done; };
    const first = post(id);
    await issued.done;
    const stopped = await archive(id);
    assert.equal(stopped.status, 409);
    assert.match(stopped.error, /剛剛按過重新簽發.*金鑰沒有動.*請等兩分鐘/);
    assert.equal(await statusOf(id), "active");
    resume.fire();
    assert.equal((await first).status, 200);
    await checkOutcome(id, [await first], "tok-old");
    const done = await archive(id);
    assert.equal(done.status, 200);
    await checkArchived(id, done);
  });

  test("封存對重新簽發：封存先查完、新金鑰才發出來，不會掛到已封存的軟體上", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    const resume = signal();
    let rotating;
    hooks.deleting = async () => {
      hooks.deleting = null;
      hooks.generated = async () => { hooks.generated = null; resume.fire(); };
      rotating = post(id);
      await resume.done;
      await waitForLock();
    };
    const archived = await archive(id);
    const rotated = await rotating;
    assert.deepEqual([archived.status, rotated.status], [200, 409]);
    assert.match(rotated.error, /被另一次操作封存了/);
    await checkArchived(id, archived);
  });

  test("封存對重新簽發：剛換好、交出去之前被封存，不說成功", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    let archived;
    hooks.deleting = async () => { hooks.deleting = null; archived = await archive(id); };
    const rotated = await post(id);
    assert.deepEqual([archived.status, rotated.status], [200, 409]);
    assert.match(rotated.error, /封存了，金鑰已經全部停用，這一把也不能用/);
    await checkArchived(id, archived);
  });

  test("封存對重新簽發：停用的是鎖裡重新讀到的那一把，不是進來時的", async () => {
    await addKey("tok-old", { alias: "甲" });
    await addKey("tok-later");
    const id = await addApp("甲", "tok-old");
    const free = await holdLock("甲");
    const waiting = archive(id);
    await waitForLock();
    await q(`UPDATE costscale.apps SET vkey_id = 'tok-later' WHERE id = $1`, [id]);
    await q(`DELETE FROM "LiteLLM_VerificationToken" WHERE token = 'tok-old'`);
    await free();
    const done = await waiting;
    assert.equal(done.status, 200);
    await checkArchived(id, done);
  });

  test("封存對改名：排隊時名稱被改掉，什麼都不動", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    const free = await holdLock("甲");
    const waiting = archive(id);
    await waitForLock();
    await q(`UPDATE costscale.apps SET name = '乙' WHERE id = $1`, [id]);
    await free();
    assert.equal((await waiting).status, 409);
    assert.deepEqual([await statusOf(id), await tokens()], ["active", ["tok-old"]]);
  });

  test("封存對新增同名：剛存好就被封存，新增的人不會以為成功", async () => {
    const issued = signal();
    const resume = signal();
    hooks.generated = async () => { hooks.generated = null; issued.fire(); await resume.done; };
    const creating = create("甲");
    await issued.done;
    const free = await holdLock("甲");
    resume.fire();
    await waitForLock(1);
    // 新增的排第一、封存的排第二：新增一存好，封存馬上接著做
    const archiving = (async () => {
      for (;;) {
        const [row] = await q(`SELECT id FROM costscale.apps WHERE name = '甲'`);
        if (row) return archive(row.id);
      }
    })();
    await free();
    const [created, archived] = await Promise.all([creating, archiving]);
    assert.equal(archived.status, 200);
    assert.ok([201, 409].includes(created.status), JSON.stringify(created));
    if (created.status === 409) assert.match(created.error, /就被另一次操作封存了/);
    assert.deepEqual(await tokens(), []);
    assert.equal((await create("甲")).status, 409, "封存過的名稱不能再用");
    assert.deepEqual(await tokens(), []);
  });

  test("封存：閘道逾時沒停用，狀態不變；閘道晚點才停用，再按一次就成功", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    hooks.late = () => true;
    const failed = await archive(id);
    assert.equal(failed.status, 503);
    assert.match(failed.error, /沒有封存.*仍然有效/);
    assert.deepEqual([await statusOf(id), await tokens()], ["active", ["tok-old"]]);
    hooks.late = null;
    await q(`DELETE FROM "LiteLLM_VerificationToken"`);
    assert.equal((await archive(id)).status, 200);
  });

  // ── 鎖的時限與釋放 ──
  test("等不到鎖：新增、重新簽發、封存都在幾秒內回 409，不留金鑰，舊金鑰照用", async () => {
    await addKey("tok-a", { alias: "甲" });
    await addKey("tok-b", { alias: "乙" });
    const a = await addApp("甲", "tok-a");
    const b = await addApp("乙", "tok-b");
    const frees = await Promise.all(["甲", "乙", "丙"].map(holdLock));
    const start = Date.now();
    const results = await Promise.all([archive(a), post(b), create("丙")]);
    const took = Date.now() - start;
    await Promise.all(frees.map((free) => free()));
    for (const r of results) {
      assert.equal(r.status, 409, JSON.stringify(r));
      assert.match(r.error, /還沒有處理完，等了幾秒.*請等一分鐘，重新整理這一頁，再按一次/);
    }
    assert.ok(took < 12_000, `花了 ${took} 毫秒`);
    assert.deepEqual(await tokens(), ["tok-a", "tok-b"]);
    assert.deepEqual([await statusOf(a), (await appRow(b)).vkey_id], ["active", "tok-b"]);
    assert.equal((await q(`SELECT key_alias FROM "LiteLLM_VerificationToken" WHERE token = 'tok-b'`))[0].key_alias, "乙");
  });

  test("鎖一定會放開：程式出錯、查詢失敗、連線被切斷", async () => {
    await assert.rejects(db.withKeyNameLock("甲", async () => { throw new Error("程式出錯"); }), /程式出錯/);
    assert.equal(await locksHeld(), 0);
    await assert.rejects(db.withKeyNameLock("甲", (c) => c.query("SELECT 1/0")), /division by zero/);
    assert.equal(await locksHeld(), 0);
    // 裡面自己吞掉查詢失敗的話，交易其實已經取消，不可以當成完成
    await assert.rejects(db.withKeyNameLock("甲", (c) => c.query("SELECT 1/0").catch(() => "吞掉")), /交易已經取消/);
    assert.equal(await locksHeld(), 0);
    // 等閘道的時候連線被切斷：沒有查詢在跑，錯誤會用事件發出來，不能讓整個程式停掉
    await assert.rejects(
      db.withKeyNameLock("甲", async (c) => {
        const [{ pid }] = (await c.query("SELECT pg_backend_pid() AS pid")).rows;
        await q("SELECT pg_terminate_backend($1)", [pid]);
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(await locksHeld(), 0);
      })
    );
    assert.equal(await db.withKeyNameLock("甲", async () => "拿得到"), "拿得到");
    // 這一端整個不見時，靠資料庫自己收回
    const limit = await db.withKeyNameLock("甲", async (c) => (await c.query("SHOW idle_in_transaction_session_timeout")).rows[0]);
    assert.deepEqual(limit, { idle_in_transaction_session_timeout: "1min" });
  });

  test("封存到一半資料庫連線被切斷：說清楚金鑰已停用、封存不確定；再按一次成功", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    hooks.deleting = async () => {
      hooks.deleting = null;
      await q(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted`);
    };
    const cut = await archive(id);
    assert.equal(cut.status, 503);
    assert.match(cut.error, /不確定金鑰有沒有停用/);
    assert.equal(await statusOf(id), "active");
    assert.equal((await archive(id)).status, 200);
    assert.deepEqual(await tokens(), []);
  });

  test("同時封存 10 個不同軟體、閘道又很慢：其他頁面照樣讀得到，排不到的回 409", async () => {
    const ids = [];
    for (let i = 0; i < 10; i++) {
      await addKey(`tok-${i}`);
      ids.push(await addApp(`軟體${i}`, `tok-${i}`));
    }
    const slow = signal();
    hooks.deleting = () => slow.done;
    const all = ids.map(archive);
    for (let i = 0; i < 200 && (await locksHeld()) < 5; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(await locksHeld(), 5);
    const start = Date.now();
    const reads = await Promise.all(Array.from({ length: 30 }, () => db.listApps()));
    const took = Date.now() - start;
    assert.ok(reads.every((r) => r.length === 10), "每一頁都讀到 10 個軟體");
    assert.ok(took < 4_000, `讀取花了 ${took} 毫秒`);
    // 五個都被拒絕才放行。只等第一個的話，其他還在排隊的會接到空出來的位子，也封存成功。
    let refused = 0;
    await new Promise((resolve, reject) => {
      for (const p of all) {
        p.then((r) => {
          assert.equal(r.status, 409);
          if (++refused === 5) resolve();
        }).catch(reject);
      }
    });
    slow.fire();
    const results = await Promise.all(all);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 409, 409, 409, 409, 409]);
    for (const [i, r] of results.entries()) {
      assert.equal(await statusOf(ids[i]), r.status === 200 ? "archived" : "active");
      assert.equal((await tokens()).includes(`tok-${i}`), r.status !== 200);
    }
    assert.equal(await locksHeld(), 0);
  });

  // ── 換金鑰途中改設定：說改好了，現在的金鑰上就一定要有 ──
  const CHANGES = [
    ["上限", (id) => setLimit(id, 5), (k) => assert.equal(k.max_budget, 5)],
    ["可用模型", (id) => setModels(id, ["groq-z"]), (k) => assert.deepEqual(k.models, ["groq-z"])],
    ["訂閱額度", (id) => setSubs(id, ["sub-claude"]), (k) => assert.ok(k.models.includes("sub-claude"))],
  ];
  for (const [title, change, check] of CHANGES) {
    test(`換金鑰途中改${title}：改的有生效，換金鑰請他再按一次，再按就帶著新設定`, async () => {
      await addKey("tok-old", { alias: "甲" });
      const id = await addApp("甲", "tok-old");
      const issued = signal();
      const resume = signal();
      hooks.generated = async () => { hooks.generated = null; issued.fire(); await resume.done; };
      const rotating = post(id);
      await issued.done;
      assert.equal((await change(id)).status, 200);
      resume.fire();
      const rotated = await rotating;
      assert.equal(rotated.status, 409);
      assert.match(rotated.error, /剛好被改過.*再按一次重新簽發.*舊金鑰照常可用/);
      assert.deepEqual([(await appRow(id)).vkey_id, await tokens()], ["tok-old", ["tok-old"]]);
      check(await keyNow(id));
      assert.equal((await post(id)).status, 200);
      check(await keyNow(id));
    });

    test(`改${title}時排在換金鑰後面：寫到換好的新金鑰`, async () => {
      await addKey("tok-old", { alias: "甲" });
      const id = await addApp("甲", "tok-old");
      const free = await holdLock("甲");
      const rotating = post(id);
      await waitForLock(1);
      const changing = change(id);
      await waitForLock(2);
      await free();
      assert.deepEqual([(await rotating).status, (await changing).status], [200, 200]);
      assert.notEqual((await appRow(id)).vkey_id, "tok-old");
      check(await keyNow(id));
    });

    test(`改${title}：拿不到鎖回 409，什麼都不動`, async () => {
      await addKey("tok-old", { alias: "甲" });
      const id = await addApp("甲", "tok-old");
      const before = await keyNow(id);
      const free = await holdLock("甲");
      const res = await change(id);
      await free();
      assert.equal(res.status, 409);
      assert.match(res.error, /還沒有處理完.*請等一分鐘，重新整理這一頁，再按一次/);
      assert.deepEqual(await keyNow(id), before);
      assert.deepEqual(await q(`SELECT * FROM costscale.app_subscriptions`), []);
    });
  }

  test("換金鑰途中勾訂閱，存進資料庫但推送失敗：不會換出一把沒有新訂閱的金鑰", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    const issued = signal();
    const resume = signal();
    hooks.generated = async () => { hooks.generated = null; issued.fire(); await resume.done; };
    const rotating = post(id);
    await issued.done;
    hooks.any = async (path, body) => { if (path === "/key/update" && body.models) throw new Error("逾時"); };
    const changed = await setSubs(id, ["sub-claude"]);
    assert.match(changed.warning, /推送到閘道失敗/);
    hooks.any = null;
    resume.fire();
    assert.equal((await rotating).status, 409);
    assert.equal((await post(id)).status, 200);
    assert.ok((await keyNow(id)).models.includes("sub-claude"));
  });

  test("換金鑰同時改上限與可用模型，隨機先後 60 次：說改好了的都在現在的金鑰上", async () => {
    let rotatedOk = 0;
    const seedRandom = (n) => { const x = Math.sin(n) * 10_000; return x - Math.floor(x); };
    for (let i = 0; i < 60; i++) {
      await q(`TRUNCATE costscale.apps, "LiteLLM_VerificationToken" CASCADE`);
      await addKey("tok-old", { alias: "甲" });
      const id = await addApp("甲", "tok-old");
      let n = 0;
      hooks.any = () => new Promise((r) => setTimeout(r, seedRandom(i * 31 + n++) * 12));
      const later = (k, fn) => new Promise((r) => setTimeout(r, seedRandom(i * 7 + k) * 60)).then(fn);
      // 三種輪流：完全隨機、新金鑰發出來才改、存好新金鑰才改。後兩種保證兩種先後都測到，不受機器快慢影響
      const start = signal();
      if (i % 3 === 0) start.fire();
      hooks.generated = i % 3 === 1 ? async () => { start.fire(); await new Promise((r) => setTimeout(r, 30)); } : null;
      hooks.deleting = i % 3 === 2 ? async () => start.fire() : null;
      const [rotated, limited, modeled] = await Promise.all([
        later(1, () => post(id)),
        start.done.then(() => later(2, () => setLimit(id, 5 + i))),
        start.done.then(() => later(3, () => setModels(id, ["groq-z"]))),
      ]);
      const now = await keyNow(id);
      const all = JSON.stringify([i, rotated, limited, modeled]);
      assert.deepEqual([limited.status, modeled.status], [200, 200], all);
      assert.deepEqual([now.max_budget, now.models], [5 + i, ["groq-z"]], all);
      assert.ok([200, 409].includes(rotated.status), all);
      if (rotated.status === 200) rotatedOk++;
      assert.equal((await tokens()).length, 1, all);
    }
    assert.ok(rotatedOk >= 20, `存好才改的那 20 次都要成功，實際 ${rotatedOk} 次`);
  });

  test("重新同步：一個軟體拿一次鎖；被占住的列為這次沒同步到，其他照做", async () => {
    const ids = [];
    for (const n of ["甲", "乙", "丙"]) {
      await addKey(`tok-${n}`, { alias: n });
      ids.push(await addApp(n, `tok-${n}`));
    }
    await q(`UPDATE "LiteLLM_VerificationToken" SET models = '{gemini-x,已經下架}'`);
    await addApp("丁", "早就不在的");
    let most = 0;
    hooks.any = async () => { most = Math.max(most, await locksHeld()); };
    const free = await holdLock("乙");
    const start = Date.now();
    const res = await resync();
    const took = Date.now() - start;
    await free();
    assert.equal(res.status, 200);
    assert.deepEqual(res.synced.sort(), ["丙", "甲"].sort());
    const why = Object.fromEntries(res.failed.map((f) => [f.name, f.error]));
    assert.match(why["乙"], /這次沒同步到.*還沒有處理完/);
    assert.match(why["丁"], /已經不在閘道上，請先重新簽發金鑰/);
    assert.deepEqual([(await keyNow(ids[0])).models, (await keyNow(ids[1])).models], [["gemini-x"], ["gemini-x", "已經下架"]]);
    assert.ok(most <= 2, `同時握著 ${most} 把鎖（含測試占住的那一把）`);
    assert.ok(took < 4_500, `花了 ${took} 毫秒`);
  });

  test("重新同步途中換了金鑰：推到現在的那一把", async () => {
    await addKey("tok-old", { alias: "甲" });
    await addKey("tok-later", { alias: "乙" });
    const id = await addApp("甲", "tok-old");
    await q(`UPDATE "LiteLLM_VerificationToken" SET models = '{gemini-x,已經下架}'`);
    const free = await holdLock("甲");
    const syncing = resync();
    await waitForLock();
    await q(`UPDATE costscale.apps SET vkey_id = 'tok-later' WHERE id = $1`, [id]);
    await free();
    assert.deepEqual((await syncing).synced, ["甲"]);
    assert.deepEqual((await keyNow(id)).models, ["gemini-x"]);
  });

  test("封存時閘道斷線、稍後才真的停用：之後按重新簽發走得通，訂閱、上限、舊金鑰紀錄都還在", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old", ["更舊的"]);
    assert.equal((await setSubs(id, ["sub-claude"])).status, 200);
    assert.equal((await setLimit(id, 5)).status, 200);
    let pending;
    hooks.late = (list) => { hooks.late = null; pending = list; return true; };
    assert.equal((await archive(id)).status, 503);
    await q(`DELETE FROM "LiteLLM_VerificationToken" WHERE token = ANY($1)`, [pending]);
    for (const res of [await setLimit(id, 9), await setModels(id, ["groq-z"])]) {
      assert.equal(res.status, 409);
      assert.match(res.error, /請先重新簽發金鑰/);
    }
    const asked = await post(id);
    assert.deepEqual([asked.status, asked.code, await tokens()], [409, "old_key_missing", []]);
    const done = await post(id, { confirmDefaultModels: true });
    assert.equal(done.status, 200);
    assert.match(done.warning, /請重新設定可用模型/);
    const row = await appRow(id);
    assert.deepEqual([`sk-${row.vkey_id}`, row.retired_vkey_ids], [done.key, ["更舊的", "tok-old"]]);
    assert.deepEqual(await keyNow(id), { models: ["gemini-x", "gemini-y", "groq-z", "sub-claude"], max_budget: 5 });
    assert.equal((await setModels(id, ["groq-z"])).status, 200, "照提醒重新設定可用模型");
    assert.equal((await post(id)).status, 200, "之後換金鑰恢復正常");
    assert.deepEqual((await keyNow(id)).models, ["groq-z", "sub-claude"]);
  });

  test("停用中的模型：儲存可用模型、重新同步、換金鑰都留著；設定檔讀不到也不會弄丟", async () => {
    await addKey("tok-old", { alias: "甲" });
    const id = await addApp("甲", "tok-old");
    const models = async () => (await keyNow(id)).models.toSorted();
    const set = (list) => q(`UPDATE "LiteLLM_VerificationToken" SET models = $1`, [list]);
    try {
      for (const [text, kept] of [
        ["model_list: []\n#~off   - model_name: parked\n", ["parked"]],
        ["model_list: [", ["gone", "parked"]],
      ]) {
        writeFileSync(configFile, text);
        for (const act of [() => setModels(id, ["gemini-x"]), resync, () => post(id)]) {
          await set(["gemini-x", "parked", "gone"]);
          assert.equal((await act()).status, 200);
          assert.deepEqual(await models(), ["gemini-x", ...kept].toSorted(), text);
        }
      }
    } finally {
      writeFileSync(configFile, "model_list: []\n");
    }
  });

  // ── 既有資料的各種樣子，每一種都做四件事 ──
  const old = (n, more) => addKey(`k-${n}`, { alias: n, metadata: { app: "甲" }, ...more }).then(() => `k-${n}`);
  const SHAPES = {
    "舊格式（metadata 只有 app）": async () => [await old("甲")],
    "metadata 空": async () => [await old("甲", { metadata: {} })],
    "metadata 是 null": async () => {
      await old("甲");
      await q(`UPDATE "LiteLLM_VerificationToken" SET metadata = 'null' WHERE token = 'k-甲'`);
      return ["k-甲"];
    },
    "retired 三把：兩把還活著": async () => [await old("甲"), [await old("甲-retired-1"), "不在", await old("甲-retired-2", { metadata: {} })]],
    "retired 二十把都不在": async () => [await old("甲"), Array.from({ length: 20 }, (_, i) => `不在${i}`)],
    "現行那把早已不在": async () => ["不在"],
    "現行不在、retired 有一把活著": async () => ["不在", [await old("甲-retired-3")]],
    "vkey_id 是 null": async () => [null],
    "vkey_id 是 null、retired 有一把活著": async () => [null, [await old("甲-retired-4")]],
    "vkey_id 是空字串": async () => [""],
    "別名和軟體名不同": async () => [await old("以前的名字")],
    "沒有別名": async () => {
      await old("甲");
      await q(`UPDATE "LiteLLM_VerificationToken" SET key_alias = NULL WHERE token = 'k-甲'`);
      return ["k-甲"];
    },
    "別名卡在 -retired-": async () => [await old("甲-retired-1766000000000")],
    "正式名稱被舊格式孤兒占住": async () => [await old("甲-retired-5"), [], await old("甲")],
    "現行那把被停用（blocked）": async () => {
      await old("甲");
      await q(`UPDATE "LiteLLM_VerificationToken" SET blocked = true WHERE token = 'k-甲'`);
      return ["k-甲"];
    },
  };
  for (const [title, make] of Object.entries(SHAPES)) {
    test(`既有資料｜${title}：換金鑰、封存、上限、可用模型都有出路`, async () => {
      const setup = async () => {
        await q(`TRUNCATE costscale.apps, "LiteLLM_VerificationToken" CASCADE`);
        const [vkey, retired = [], orphan] = await make();
        await addKey("旁邊的", { metadata: { app: "旁邊" } });
        await addApp("旁邊", "旁邊的");
        const live = !!vkey && (await tokens()).includes(vkey);
        return { id: await addApp("甲", vkey, retired), vkey, live, orphan };
      };

      let s = await setup();
      let res = await post(s.id);
      if (s.vkey && !s.live) {
        assert.deepEqual([res.status, res.code], [409, "old_key_missing"]);
        res = await post(s.id, { confirmDefaultModels: true });
      }
      if (s.orphan) {
        assert.equal(res.status, 409);
        assert.doesNotMatch(res.error, /請換一個名稱/);
        assert.equal((await appRow(s.id)).vkey_id, s.vkey);
      } else {
        assert.equal(res.status, 200, JSON.stringify(res));
        assert.equal(res.key, `sk-${(await appRow(s.id)).vkey_id}`);
        assert.ok(!(await tokens()).includes(s.vkey), "舊的已停用");
      }
      assert.ok((await tokens()).includes("旁邊的"));

      s = await setup();
      assert.equal((await archive(s.id)).status, 200);
      assert.deepEqual([await statusOf(s.id), await tokens()], ["archived", ["旁邊的"]]);

      for (const change of [() => setLimit(s.id, 5), () => setModels(s.id, ["groq-z"])]) {
        s = await setup();
        res = await change();
        assert.equal(res.status, s.live ? 200 : s.vkey ? 409 : 400, JSON.stringify(res));
        if (!s.live) assert.match(res.error, /請先「?重新簽發金鑰/);
      }
    });
  }

  test("測試金鑰留下的紀錄：算在健康檢查與手動測試，不會說成已撤銷的金鑰", async () => {
    const row = (id, key, alias) =>
      q(
        `INSERT INTO "LiteLLM_SpendLogs" (request_id, call_type, api_key, model, spend, total_tokens, "startTime", "endTime", metadata)
         VALUES ($1, 'acompletion', $2, 'm', 0, 2, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', $3)`,
        [id, key, JSON.stringify(alias ? { user_api_key_alias: alias } : {})]
      );
    await row("h1", "litellm-internal-health-check", "litellm-internal-health-check");
    await row("h2", "master", null);
    await row("h3", "old", "舊軟體");
    const [from, to] = [new Date(Date.now() - 864e5 * 400), new Date(Date.now() + 864e5 * 400)];
    const u = await db.getUnattributedUsage(from, to);
    assert.deepEqual([u.masterKey.calls, u.retired.map((r) => r.alias)], [2, ["舊軟體"]]);
    const apps = (await db.getUsageExportRows(from, to)).map((r) => r.app);
    assert.deepEqual(apps.sort(), ["(未對應)", "舊軟體"].sort());
  });

  test("登記贈金帳號與免費額度：真的寫得進去，同時按兩次也只有一筆", async () => {
    await q(`INSERT INTO costscale.billing_export_state (source, max_usage_day) VALUES ('t-credit', '2026-12-01') ON CONFLICT DO NOTHING`);
    const pool = { label: "公司", billingSource: "t-credit", consoleUrl: null, balanceTwd: 1000, warnBelowTwd: 300 };
    const results = await Promise.all([db.createCreditPool(pool), db.createCreditPool(pool), db.createCreditPool(pool)]);
    assert.deepEqual(results.sort(), ["ok", "taken", "taken"]);
    assert.equal(await db.createCreditPool({ ...pool, billingSource: "沒有這份" }), "no-source");
    assert.deepEqual((await db.listCreditSources()).find((s) => s.source === "t-credit"), {
      source: "t-credit",
      dataThrough: "2026-12-01",
      used: true,
    });
    const saved = (await db.evaluateCreditPools()).find((p) => p.billingSource === "t-credit");
    assert.deepEqual([saved.label, saved.estimateTwd, saved.warnBelowTwd, saved.level, saved.enabled], ["公司", 1000, 300, "ok", true]);

    const quota = { modelName: "t-free", provider: "Groq", keyCount: 2, limitRpd: 30, limitTpd: null };
    assert.deepEqual([await db.createQuotaPool(quota), await db.createQuotaPool({ ...quota, limitRpd: 99 })], ["ok", "exists"]);
    const row = (await db.listQuotaPools()).find((p) => p.model_name === "t-free");
    assert.deepEqual([row.poolLimitRpd, row.limit_tpd, row.source, row.enabled], [60, null, "user", true]);
    // 還沒填金鑰的模型是 0 把，資料表最少要 1
    assert.equal(await db.createQuotaPool({ ...quota, modelName: "t-empty", keyCount: 0 }), "ok");
  });

  test("額度使用率：帶出最後收到的時間，超過一小時算舊，跟總覽同一條規則", async () => {
    await q("DELETE FROM costscale.sub_usage");
    await q("DELETE FROM costscale.sub_usage_history");
    for (const [provider, age, reset] of [["fresh", "59 minutes", "3 days"], ["old", "61 minutes", "3 days"], ["gone", "5 days", "-1 days"]]) {
      await q(
        `INSERT INTO costscale.sub_usage (provider, window_label, window_seconds, used_percent, remaining_percent, reset_at, plan, limit_reached, fetched_at)
         VALUES ($1, 'Weekly', 604800, 40, 60, now() + $3::interval, 'Plus', FALSE, now() - $2::interval)`,
        [provider, age, reset]
      );
      await q(
        `INSERT INTO costscale.sub_usage_history (provider, window_label, used_percent, remaining_percent, reset_at, fetched_at)
         SELECT provider, window_label, used_percent, remaining_percent, reset_at, fetched_at FROM costscale.sub_usage WHERE provider = $1`,
        [provider]
      );
    }
    const { rows, error } = await db.getSubQuotaUsage();
    assert.equal(error, null);
    const by = Object.fromEntries(rows.map((r) => [r.provider, r]));
    assert.deepEqual([by.fresh.stale, by.old.stale, by.gone.stale], [false, true, true]);
    assert.deepEqual([by.fresh.ageMinutes, by.old.ageMinutes], [59, 61]);
    assert.ok(by.gone.resetAt < new Date() && by.gone.currentResetAt === null);
    const home = Object.fromEntries((await db.listSubUsage()).map((r) => [r.provider, r]));
    for (const p of ["fresh", "old", "gone"]) {
      assert.deepEqual([by[p].stale, by[p].ageMinutes, by[p].fetchedAt], [home[p].stale, home[p].ageMinutes, home[p].fetchedAt], p);
    }
    await q("DELETE FROM costscale.sub_usage");
    await q("DELETE FROM costscale.sub_usage_history");
  });

  test("額度使用率：這週中途歸零過，這週已用跟總覽一樣是最後的數字，另外帶出最高到過多少", async () => {
    await q("DELETE FROM costscale.sub_usage");
    await q("DELETE FROM costscale.sub_usage_history");
    // 每一項：這週依序收到的數字；前面都有兩個已結束的週期，各到過 20 與 30
    const weeks = { reset: [60, 22, 47, 50, 0, 25], full: [100, 0, 10], small: [40, 36, 35], climbing: [10, 30], slow: [60, 57, 54, 51], back: [30, 10, 55] };
    const add = (provider, used, reset, ago) =>
      q(
        `INSERT INTO costscale.sub_usage_history (provider, window_label, used_percent, remaining_percent, reset_at, fetched_at)
         VALUES ($1, 'Weekly', $2::numeric, 100 - $2::numeric, date_trunc('hour', now()) + $3::interval, now() - $4::interval)`,
        [provider, used, reset, ago]
      );
    for (const [provider, used] of Object.entries(weeks)) {
      await add(provider, 20, "-11 days", "12 days");
      // 已結束的週期中途也歸零過：算法不變，看的是最高的 30
      await add(provider, 30, "-4 days", "6 days");
      await add(provider, 2, "-4 days", "5 days");
      for (const [i, u] of used.entries()) await add(provider, u, "3 days", `${(used.length - i) * 15 - 10} minutes`);
      await q(
        `INSERT INTO costscale.sub_usage (provider, window_label, window_seconds, used_percent, remaining_percent, reset_at, plan, limit_reached, fetched_at)
         SELECT provider, window_label, 604800, used_percent, remaining_percent, reset_at, 'Plus', FALSE, fetched_at
           FROM costscale.sub_usage_history WHERE provider = $1 ORDER BY fetched_at DESC LIMIT 1`,
        [provider]
      );
    }
    const { rows, error } = await db.getSubQuotaUsage();
    assert.equal(error, null);
    const by = Object.fromEntries(rows.map((r) => [r.provider, r]));
    const home = Object.fromEntries((await db.listSubUsage()).map((r) => [r.provider, r.usedPercent]));
    for (const [p, used] of Object.entries(weeks)) {
      assert.equal(by[p].currentUsed, used.at(-1), p);
      assert.equal(by[p].currentUsed, home[p], p);
      assert.equal(by[p].currentPeak, Math.max(...used), p);
      assert.deepEqual([by[p].endedCycles, by[p].avgPeak, by[p].maxPeak, by[p].fullCycles], [2, 25, 30, 0], p);
    }
    assert.deepEqual(
      Object.keys(weeks).map((p) => [p, by[p].currentDropTo]),
      [["reset", 0], ["full", 0], ["small", null], ["climbing", null], ["slow", 51], ["back", 10]]
    );
    // 這週用滿過，歸零之後現在只有一成：不能說成用太少
    assert.equal(by.full.recommendation, "hit-limit");
    await q("DELETE FROM costscale.sub_usage");
    await q("DELETE FROM costscale.sub_usage_history");
  });

  test("同時重新簽發 10 個不同軟體，閘道正常：全部成功", async () => {
    const ids = [];
    for (let i = 0; i < 10; i++) {
      await addKey(`tok-${i}`, { alias: `軟體${i}` });
      ids.push(await addApp(`軟體${i}`, `tok-${i}`));
    }
    assert.deepEqual((await Promise.all(ids.map(post))).map((r) => r.status), Array(10).fill(200));
  });
}
