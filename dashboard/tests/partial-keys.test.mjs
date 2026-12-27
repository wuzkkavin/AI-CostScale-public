// 範本留了 5 格免費金鑰，多數人只填 1 把。閘道啟動時會拿掉沒填的那幾格（scripts/litellm-entry.py），
// 這時金鑰測試、把數、免費額度都要照「真的有填的」算。
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fake, reset, req } from "./fake-api.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partial-keys-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
process.env.LITELLM_CONFIG_PATH = path.join(dir, "config.yaml");
process.env.UPSTREAM_KEY_SPOOL = dir;
const SLOTS = [1, 2, 3, 4, 5].map((i) => `FREE_${i}`);
const slot = (env) => `  - { model_name: pool, litellm_params: { model: gemini/a, api_key: os.environ/${env} }, model_info: { pricing_type: free } }\n`;
const OFF = "#~off   - model_name: old\n#~off     litellm_params:\n#~off       model: gemini/old\n#~off       api_key: os.environ/FREE_1\n";
const writeConfig = (extra = "") => fs.writeFileSync(process.env.LITELLM_CONFIG_PATH, `model_list:\n${SLOTS.map(slot).join("")}${extra}`);

/** 閘道實際載入的部署；tested 是被要求測試的部署編號。 */
let live = [];
let tested = [];
const gateway = (pathname) =>
  pathname === "/health"
    ? { healthy_endpoints: [{}], unhealthy_endpoints: [] }
    : { data: live.map((id) => ({ model_name: "pool", litellm_params: { model: "gemini/a" }, model_info: { id, mode: "chat" } })) };
const send = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const u = new URL(String(url));
  if (u.pathname === "/health") tested.push(u.searchParams.get("model_id"));
  return send(url, init);
};

const keys = await import("../lib/keys.ts");
const { POST } = await import("../app/api/upstream-keys/test/route.ts");
const { freeQuota } = await import("../lib/home-view.ts");

/** 哪幾格填了真的金鑰，其餘是範本的佔位字（blank 時是空白）。 */
const fill = (envs, rest = "lder") =>
  fs.writeFileSync(path.join(dir, "_tails.json"), JSON.stringify({ tails: Object.fromEntries(SLOTS.map((e) => [e, envs.includes(e) ? `r${e.at(-1)}Xy` : rest])) }));
const press = async (envName, modelName = "pool") => {
  tested = [];
  const res = await POST(req("POST", "/x", { body: { envName, modelName } }));
  return { status: res.status, tested, ...(await res.json()) };
};
beforeEach(() => {
  reset({ gateway });
  writeConfig();
});

test("5 格只填 1 把：測得到，而且測的就是那一把，不管填在第幾格", async () => {
  live = ["real"];
  for (const rest of ["lder", ""]) {
    for (const env of SLOTS) {
      fill([env], rest);
      const r = await press(env);
      assert.deepEqual([r.status, r.tested, r.result?.verdict], [200, ["real"], "ok"], `${env} ${rest}`);
    }
  }
});

test("填 2 把：各自對到自己的部署", async () => {
  fill(["FREE_2", "FREE_5"]);
  live = ["d2", "d5"];
  assert.deepEqual([(await press("FREE_2")).tested, (await press("FREE_5")).tested], [["d2"], ["d5"]]);
});

test("5 把全填：每一把對到自己的部署", async () => {
  fill(SLOTS);
  live = ["d1", "d2", "d3", "d4", "d5"];
  for (const [i, env] of SLOTS.entries()) assert.deepEqual((await press(env)).tested, [live[i]]);
});

test("沒填的那一格不能測，也不拿別把去測", async () => {
  fill(["FREE_1"]);
  live = ["real"];
  const one = await press("FREE_3");
  assert.deepEqual([one.status, one.tested], [400, []]);
  assert.match(one.error, /還沒填/);
  // 一把都沒填時閘道維持原狀，5 格都會載入
  fill([]);
  live = ["d1", "d2", "d3", "d4", "d5"];
  for (const env of SLOTS) assert.deepEqual([(await press(env)).status, tested], [400, []]);
});

test("真的不一致時照樣擋下來", async () => {
  const cases = [
    ["補了第 2 把但閘道還沒重建", ["FREE_1", "FREE_2"], ["d1"]],
    ["閘道還載著舊的 5 格", ["FREE_1"], ["d1", "d2", "d3", "d4", "d5"]],
    ["全填但閘道少一筆", SLOTS, ["d1", "d2", "d3", "d4"]],
    ["閘道一筆都沒有", ["FREE_1"], []],
  ];
  for (const [why, filled, loaded] of cases) {
    fill(filled);
    live = loaded;
    assert.deepEqual([(await press("FREE_1")).status, tested], [409, []], why);
  }
  // 讀不到金鑰結尾就分不出哪幾格沒填，不猜
  fs.rmSync(path.join(dir, "_tails.json"));
  live = ["d1"];
  assert.deepEqual([(await press("FREE_1")).status, tested], [409, []]);
});

test("停用的模型不算進筆數，也不能測", async () => {
  writeConfig(OFF);
  fill(["FREE_1"]);
  live = ["real"];
  assert.equal((await press("FREE_1", "old")).status, 404);
  assert.deepEqual((await press("FREE_1")).tested, ["real"]);
});

const pool = { id: 1, model_name: "pool", provider: "Google", key_count: 5, limit_rpd: 500, limit_tpd: null, source: "default", enabled: true, note: null, usedRequests: 100, failedRequests: 0, usedTokens: 0, poolLimitRpd: 2500, poolLimitTpd: null, pctRequests: 4, pctTokens: null, keyCountSource: "manual" };
const counted = async () => keys.applyActualKeyCounts([pool], await keys.getKeyInventory())[0];

test("免費額度的把數只算真的有填的", async () => {
  live = ["real"];
  for (const [filled, n] of [[["FREE_4"], 1], [["FREE_1", "FREE_4"], 2], [SLOTS, 5]]) {
    fill(filled);
    const p = await counted();
    assert.deepEqual([p.key_count, p.poolLimitRpd, p.pctRequests, p.keyCountSource], [n, 500 * n, 100 / (5 * n), "gateway"]);
    assert.equal((await keys.listQuotaCandidates()).items[0].keyCount, n);
  }
});

test("一把都沒填：把數是 0，沒有合計上限，總覽不寫成剩 0 次或沒填上限", async () => {
  fill([]);
  live = ["d1", "d2", "d3", "d4", "d5"];
  const p = await counted();
  assert.deepEqual([p.key_count, p.poolLimitRpd, p.pctRequests, p.keyCountSource], [0, null, null, "gateway"]);
  const q = freeQuota([p]);
  assert.deepEqual([q.measurable, q.noKeyCount, q.unsetCount], [false, 1, 0]);
  // 設定檔裡沒有這個模型時，仍然用手填的把數
  const gone = keys.applyActualKeyCounts([{ ...pool, model_name: "gone" }], await keys.getKeyInventory())[0];
  assert.deepEqual([gone.key_count, gone.keyCountSource], [5, "manual"]);
});

test("新增免費額度項目：還沒填金鑰也存得進去（資料表最少要 1 把）", async () => {
  fill([]);
  const quota = await import("../app/api/quota-pools/route.ts");
  reset({ gateway, rows: [[/INSERT/, [{ id: 1 }]]] });
  assert.equal((await quota.POST(req("POST", "/x", { body: { modelName: "pool" } }))).status, 200);
  assert.equal(fake.log.find((q) => /INSERT/.test(q.sql)).params[2], 1);
});

test("移除金鑰：沒填的欄位接不了手，唯一有填的那一把就是最後一把", async () => {
  const { lastKeyModels } = await import("../lib/keys-view.ts");
  live = ["real"];
  const last = async (env) => {
    const { keys: rows } = await keys.getKeyInventory();
    return lastKeyModels(rows, rows.find((r) => r.envName === env));
  };
  fill(["FREE_2"]);
  assert.deepEqual([await last("FREE_2"), await last("FREE_3")], [["pool"], []]);
  fill(["FREE_2", "FREE_3"]);
  assert.deepEqual(await last("FREE_2"), []);
});

test("模型清單的把數只算真的有填的；一把都沒填時寫還沒填金鑰", async () => {
  const { getModelCatalog } = await import("../lib/model-catalog.ts");
  const row = async () => (await getModelCatalog()).rows.find((r) => r.name === "pool");
  fill(["FREE_2", "FREE_5"]);
  assert.deepEqual([(await row()).keyCount, (await row()).account, (await row()).noKey], [2, "2 把金鑰", false]);
  fill([]);
  assert.deepEqual([(await row()).keyCount, (await row()).account, (await row()).noKey], [0, "還沒填金鑰", true]);
});

test("Vertex 專案：讀環境變數的值；沒填時寫還沒設定，不出現變數的寫法", async () => {
  writeConfig('  - { model_name: vx, litellm_params: { model: vertex_ai/g, vertex_project: os.environ/VERTEX_PROJECT } }\n');
  const { getModelCatalog } = await import("../lib/model-catalog.ts");
  const row = async () => (await getModelCatalog()).rows.find((r) => r.name === "vx");
  for (const empty of [undefined, "", " "]) {
    if (empty === undefined) delete process.env.VERTEX_PROJECT;
    else process.env.VERTEX_PROJECT = empty;
    const r = await row();
    assert.equal(r.account, "專案還沒設定");
    assert.match(r.note, /專案還沒設定/);
    assert.doesNotMatch(JSON.stringify(r), /os\.environ/);
  }
  process.env.VERTEX_PROJECT = "demo-project";
  assert.equal((await row()).account, "專案 demo-project");
  delete process.env.VERTEX_PROJECT;
});

test("第幾把也只算真的有填的", async () => {
  live = ["d2", "d5"];
  fill(["FREE_2", "FREE_5"]);
  const inv = await keys.getKeyInventory();
  const at = Object.fromEntries(inv.keys.map((k) => [k.envName, [k.slot, k.poolSize]]));
  assert.deepEqual([at.FREE_2, at.FREE_5, at.FREE_1[0]], [[1, 2], [2, 2], null]);
});
