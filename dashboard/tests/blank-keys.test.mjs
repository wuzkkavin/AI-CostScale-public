// 金鑰欄位整格留空：主機寫的對照表裡不會有這一格，儀表板要認得出它沒填。
// 對照表都由主機端腳本真的產生，見 host-tails.mjs。
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { reset, req } from "./fake-api.mjs";
import { skip, writeHostTails } from "./host-tails.mjs";

const spool = fs.mkdtempSync(path.join(os.tmpdir(), "blank-keys-"));
after(() => fs.rmSync(spool, { recursive: true, force: true }));
const config = path.join(spool, "config.yaml");
const table = path.join(spool, "_tails.json");
process.env.LITELLM_CONFIG_PATH = config;
process.env.UPSTREAM_KEY_SPOOL = spool;

const SLOTS = [1, 2, 3, 4, 5].map((i) => `FREE_${i}`);
const slot = (name, model, env, more = "") => `  - { model_name: ${name}, litellm_params: { model: ${model}, api_key: os.environ/${env}${more} } }\n`;
const CONFIG = `model_list:\n${SLOTS.map((e) => slot("pool", "gemini/a", e)).join("")}${slot("sub", "openai/sub", "BRIDGE_TOKEN", ", api_base: http://127.0.0.1:8788/v1")}${slot("vx", "vertex_ai/g", "VERTEX_KEY")}general_settings:\n  master_key: os.environ/LITELLM_MASTER_KEY\n`;
const MASTER = "LITELLM_MASTER_KEY=sk-test-0000\n";
/** 一把真的、一格留空、一格兩個引號、一格整行不見、一格範本文字。橋接與 Vertex 都留空。 */
const MIXED = `${MASTER}FREE_1=AIza-test-A1b2\nFREE_2=\nFREE_3=""\nFREE_5=placeholder\nBRIDGE_TOKEN=\nVERTEX_KEY=\n`;
const ALL_BLANK = `${MASTER}${SLOTS.map((e) => `${e}=\n`).join("")}`;

/** 閘道載入的部署。啟動時會拿掉沒填的那幾格（scripts/litellm-entry.py），所以 MIXED 只有第 1 格。 */
const DEPLOYMENTS = [["pool", "gemini/a", "d1"], ["sub", "openai/sub", "s1"]];
const gateway = (pathname) =>
  pathname === "/health"
    ? { healthy_endpoints: [{}], unhealthy_endpoints: [] }
    : { data: DEPLOYMENTS.map(([model_name, model, id]) => ({ model_name, litellm_params: { model, api_base: model_name === "sub" ? "http://127.0.0.1:8788/v1" : "" }, model_info: { id, mode: "chat" } })) };

const keys = await import("../lib/keys.ts");
const { getModelCatalog } = await import("../lib/model-catalog.ts");
const { lastKeyModels } = await import("../lib/keys-view.ts");
const { POST } = await import("../app/api/upstream-keys/test/route.ts");

const hostWrites = (env) => writeHostTails({ config, env, spool });
/** 只改表的寫入時間，其餘維持主機寫的內容。 */
const setAt = (at) => fs.writeFileSync(table, JSON.stringify({ ...JSON.parse(fs.readFileSync(table, "utf8")), at }));
const tailsOf = async () => Object.fromEntries((await keys.getKeyInventory()).keys.map((k) => [k.envName, k.tail]));
const pool = async () => (await getModelCatalog()).rows.find((r) => r.name === "pool");

beforeEach(() => {
  reset({ gateway });
  fs.writeFileSync(config, CONFIG);
  // 設定檔早就在那裡，不是剛改的
  fs.utimesSync(config, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
});

test("留空、兩個引號、整行不見都算沒填，不算成一把", { skip }, async () => {
  const { tails } = hostWrites(MIXED);
  assert.deepEqual(Object.keys(tails).sort(), ["FREE_1", "FREE_5", "LITELLM_MASTER_KEY"], "主機不會寫留空的欄位");
  const seen = await tailsOf();
  assert.deepEqual(SLOTS.map((e) => seen[e]), ["A1b2", "", "", "", "lder"]);
  assert.deepEqual([(await pool()).keyCount, (await pool()).account, (await pool()).noKey], [1, "1 把金鑰", false]);
  assert.equal((await keys.listQuotaCandidates()).items.find((i) => i.modelName === "pool").keyCount, 1);
  const { keys: rows } = await keys.getKeyInventory();
  assert.deepEqual(lastKeyModels(rows, rows.find((r) => r.envName === "FREE_1")), ["pool"], "留空的格子接不了手");
  const res = await POST(req("POST", "/x", { body: { envName: "FREE_2", modelName: "pool" } }));
  assert.equal(res.status, 400);
  // 有填的那一把對得到自己的部署，留空的不算「還沒生效」
  assert.equal((await POST(req("POST", "/x", { body: { envName: "FREE_1", modelName: "pool" } }))).status, 200);
  const { unloaded } = await keys.getKeyInventory();
  assert.equal(unloaded, 1, "只剩測試設定裡閘道本來就沒有的 vx");
});

test("裝在自己電腦上：對照表由設定工具寫，留空的寫成空字串；表裡沒有的不推成沒填", async () => {
  fs.writeFileSync(table, JSON.stringify({ tails: { FREE_1: "A1b2", FREE_2: "" }, at: new Date().toISOString() }));
  process.env.COSTSCALE_MODE = "local";
  try {
    const seen = await tailsOf();
    assert.deepEqual([seen.FREE_2, seen.FREE_4], ["", null]);
  } finally {
    delete process.env.COSTSCALE_MODE;
  }
});

test("主機上的腳本還是舊版：兩個引號會寫進表裡，照樣算沒填", { skip }, async () => {
  const table0 = hostWrites(MIXED);
  fs.writeFileSync(table, JSON.stringify({ ...table0, tails: { ...table0.tails, FREE_3: '""', FREE_4: "''" } }));
  const seen = await tailsOf();
  assert.deepEqual([seen.FREE_3, seen.FREE_4], ["", ""]);
});

test("有填的金鑰不管怎麼寫都不會說成沒填", { skip }, async () => {
  hostWrites("\ufeffexport FREE_1=AIza-test-A1b2\r\nFREE_2 = AIza-test-B2c3\r\nFREE_3: 'AIza-test-C3d4' # 備用\r\nFREE_4=\"AIza-test-D4e5\"\r\nFREE_5=placeholder # 還沒申請\r\n");
  const seen = await tailsOf();
  assert.deepEqual(SLOTS.map((e) => seen[e]), ["A1b2", "B2c3", "C3d4", "D4e5", "lder"]);
  assert.equal((await pool()).keyCount, 4);
});

test("全部留空：這個模型一把都沒填，不能用", { skip }, async () => {
  hostWrites(ALL_BLANK);
  assert.deepEqual([(await pool()).noKey, (await pool()).account], [true, "還沒填金鑰"]);
});

test("訂閱橋接與 Vertex 留空：不是供應商金鑰，維持看不出來", { skip }, async () => {
  hostWrites(MIXED);
  const { BRIDGE_TOKEN, VERTEX_KEY } = await tailsOf();
  assert.deepEqual([BRIDGE_TOKEN, VERTEX_KEY], [null, null]);
  const rows = (await getModelCatalog()).rows;
  assert.deepEqual(["sub", "vx"].map((n) => rows.find((r) => r.name === n).noKey), [false, false]);
});

test("對照表不可靠時維持看不出來，不可以全部說成沒填", { skip }, async () => {
  const unknown = async (why) => {
    const seen = await tailsOf();
    assert.deepEqual([seen.FREE_2, seen.FREE_4], [null, null], why);
    assert.equal((await pool()).noKey, false, why);
  };
  assert.deepEqual(hostWrites(null).tails, {}, "主機讀不到 .env 會寫出空表");
  await unknown("空表");
  assert.equal((await keys.getKeyInventory()).tailsFailed, true);

  const { at } = hostWrites(MIXED);
  for (const [why, value] of [["停了 21 分鐘", new Date(Date.parse(at) - 21 * 60_000).toISOString()], ["沒寫時間", undefined], ["時間看不懂", "x"], ["時間在未來", new Date(Date.parse(at) + 3_600_000).toISOString()]]) {
    setAt(value);
    await unknown(why);
  }
  setAt(new Date(Date.parse(at) - 10 * 60_000).toISOString());
  assert.equal((await tailsOf()).FREE_2, "", "主機在忙，十分鐘內還算數");
});

test("剛新增金鑰、對照表還沒跟上：不說成沒填，表更新之後才看得到結尾", { skip }, async () => {
  hostWrites(MIXED);
  fs.writeFileSync(config, CONFIG.replace("general_settings", `${slot("pool", "gemini/a", "FREE_6")}general_settings`));
  const later = new Date(Date.now() + 1000);
  fs.utimesSync(config, later, later);
  assert.equal((await tailsOf()).FREE_6, null);
  fs.utimesSync(config, new Date(Date.now() - 1000), new Date(Date.now() - 1000));
  hostWrites(`${MIXED}FREE_6=AIza-test-Z9y8\n`);
  const seen = await tailsOf();
  assert.deepEqual([seen.FREE_6, seen.FREE_2], ["Z9y8", ""]);
});
