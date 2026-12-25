// 2026-12-23 補的功能：台幣填預算、登記贈金帳號、新增免費額度項目、測試金鑰、停用模型。
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fake, reset, req, queries } from "./fake-api.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "new-features-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
process.env.LITELLM_CONFIG_PATH = path.join(dir, "config.yaml");
process.env.UPSTREAM_KEY_SPOOL = path.join(dir, "spool");
fs.writeFileSync(process.env.LITELLM_CONFIG_PATH, `model_list:
  - { model_name: paid, litellm_params: { model: openai/a, api_key: os.environ/OPENAI_KEY } }
  - { model_name: free, litellm_params: { model: groq/a, api_key: os.environ/GROQ_1 }, model_info: { pricing_type: free } }
  - { model_name: free, litellm_params: { model: groq/a, api_key: os.environ/GROQ_2 }, model_info: { pricing_type: free } }
  - { model_name: pic-image, litellm_params: { model: openai/img, api_key: os.environ/OPENAI_KEY } }
  - { model_name: draw, litellm_params: { model: openai/gpt-x, api_key: os.environ/OPENAI_KEY }, model_info: { mode: image_generation } }
  - { model_name: "wild-*", litellm_params: { model: "openrouter/*", api_key: os.environ/OR_KEY } }
  - { model_name: sub-claude, litellm_params: { model: openai/sub-claude, api_base: "http://h:8788/v1", api_key: os.environ/BRIDGE_TOKEN } }
  - { model_name: vertex, litellm_params: { model: vertex_ai/g } }
#~off   - model_name: old
#~off     litellm_params:
#~off       model: groq/old
#~off       api_key: os.environ/GROQ_1
`);

const { startMoney, moneyUsd, switchMoney } = await import("../lib/money-input.ts");
const { judgeHealth, canTest } = await import("../lib/key-test.ts");
const { appsUsing, wildcardFor } = await import("../lib/keys-disabled.ts");
const { listQuotaCandidates, getKeyInventory, listDisabledModelNames } = await import("../lib/keys.ts");
const { resyncNonSubModels } = await import("../lib/key-models.ts");
const credit = await import("../app/api/credit-pools/route.ts");
const quota = await import("../app/api/quota-pools/route.ts");
const keyTest = await import("../app/api/upstream-keys/test/route.ts");
const upstream = await import("../app/api/upstream-keys/route.ts");

beforeEach(() => reset());
const send = async (route, body) => {
  const res = await route.POST(req("POST", "/x", { body }));
  return { status: res.status, ...(await res.json()) };
};

test("預算金額：預設台幣；沒改數字時保留原本的美金，切換幣別不會少幾分錢", () => {
  let m = startMoney(32.5, 32.48);
  assert.deepEqual([m.cur, m.input, moneyUsd(m, 32.48)], ["twd", "1056", 32.5]);
  m = switchMoney(m, "usd", 32.48);
  assert.deepEqual([m.input, moneyUsd(m, 32.48)], ["32.5", 32.5]);
  const typed = { cur: "twd", input: "NT$1,000", exact: null };
  assert.equal(moneyUsd(typed, 32), 31.25);
  assert.equal(switchMoney(typed, "usd", 32).input, "31.25");
});

test("預算金額：空白、0、負數、換算後不到一分錢都不收；沒有匯率只能用美金", () => {
  for (const input of ["", "0", "-5", "abc", "0.1"]) assert.equal(moneyUsd({ cur: "twd", input, exact: null }, 32), null, input);
  assert.equal(moneyUsd({ cur: "twd", input: "300", exact: null }, null), null);
  const m = startMoney(null, null);
  assert.deepEqual([m.cur, switchMoney(m, "twd", null).cur], ["usd", "usd"]);
});

test("金鑰測試結果：每一種錯誤講對原因，原文裡的金鑰不會出現在畫面", () => {
  const bad = (error) => judgeHealth(503, { healthy_endpoints: [], unhealthy_endpoints: [{ error }] });
  assert.equal(judgeHealth(200, { healthy_endpoints: [{}], unhealthy_endpoints: [] }).verdict, "ok");
  assert.equal(bad("litellm.AuthenticationError: Incorrect API key provided").verdict, "invalid");
  assert.equal(bad("litellm.BadRequestError: API key not valid. Please pass a valid API key.").verdict, "invalid");
  assert.equal(bad("litellm.RateLimitError: quota").verdict, "quota");
  assert.equal(bad("litellm.NotFoundError: x").verdict, "model");
  const other = bad("litellm.InternalServerError: sk-abcdefghijklmnopqrstuvwxyz0123456789 boom\nstack trace: /app/secret.py");
  assert.equal(other.verdict, "unsure");
  assert.doesNotMatch(other.text, /abcdefghij|secret\.py/);
  for (const [s, b] of [[503, null], [401, { error: "x" }], [200, {}]]) assert.equal(judgeHealth(s, b).title, "沒有測到");
  // 有好有壞時不能說成功
  assert.notEqual(judgeHealth(200, { healthy_endpoints: [{}], unhealthy_endpoints: [{ error: "x" }] }).verdict, "ok");
  for (const e of ["litellm.BadRequestError: Your credit balance is too low", "APIError: Insufficient credits"]) assert.equal(bad(e).verdict, "quota", e);
  assert.doesNotMatch(bad("litellm.APIError: bad key=short-secret-1 Bearer tok-9").text, /short-secret|tok-9/);
});

test("會真的產生圖片、影片、聲音的不測：名稱、實際模型、閘道認得的用途都要看", () => {
  const can = (modelName, backendModel = "openai/gpt-x", mode = null) => canTest({ modelName, backendModel, mode });
  assert.deepEqual([can("groq-fast"), can("e", "gemini/gemini-embedding-2", "embedding"), can("a", "x/y", "chat")], [true, true, true]);
  for (const args of [["x-image"], ["veo-3"], ["whisper-1"], ["gemini-nano-banana-3"], ["draw", "openai/gpt-image-2"], ["draw", "openai/x", "image_generation"], ["say", "openai/x", "audio_speech"], ["wild-*"], ["any", "openrouter/*"]])
    assert.equal(can(...args), false, args.join(" "));
});

const info = (names) => ({ data: names.map((n) => ({ model_name: n, litellm_params: { model: "x" }, model_info: { id: `id-${n}` } })) });
test("測試金鑰：部署編號由伺服器查；找不到、沒載入、會計費的都不打", async () => {
  const paths = [];
  const gw = (names, health) => (p) => {
    paths.push(p);
    return p === "/health" ? health : info(names);
  };
  reset({ gateway: gw(["paid", "draw", "sub-claude", "free"], { healthy_endpoints: [{}], unhealthy_endpoints: [] }) });
  const ok = await send(keyTest, { envName: "OPENAI_KEY", modelName: "paid" });
  assert.deepEqual([ok.status, ok.result.verdict], [200, "ok"]);
  paths.length = 0;
  // free 有兩把，閘道只載入一把：看不出是哪一把，兩把都不能測
  for (const envName of ["GROQ_1", "GROQ_2"]) assert.equal((await send(keyTest, { envName, modelName: "free" })).status, 409, envName);
  assert.equal((await send(keyTest, { envName: "BRIDGE_TOKEN", modelName: "sub-claude" })).status, 404);
  assert.equal((await send(keyTest, { envName: "OPENAI_KEY", modelName: "draw" })).status, 400);
  assert.equal((await send(keyTest, { envName: "NOPE", modelName: "paid" })).status, 404);
  assert.equal((await send(keyTest, { envName: "OPENAI_KEY", modelName: "pic-image" })).status, 400);
  assert.equal((await send(keyTest, {})).status, 400);
  assert.equal(paths.includes("/health"), false);
  reset();
  assert.equal((await send(keyTest, { envName: "OPENAI_KEY", modelName: "paid" })).status, 503);
});

test("停用與啟用模型：只寫進佇列，名稱不合法不收", async () => {
  for (const op of ["disable", "enable"]) {
    const r = await send(upstream, { op, modelName: "paid" });
    assert.equal(r.status, 200);
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.UPSTREAM_KEY_SPOOL, `${r.id}.json`), "utf8"));
    assert.deepEqual([saved.op, saved.modelName], [op, "paid"]);
    assert.equal((await send(upstream, { op, modelName: "wild-*" })).status, 400);
  }
  assert.equal(fake.calls.length, 0);
});

test("停用中的名稱不能拿來開新模型", async () => {
  const body = { provider: "groq", modelName: "old", envVar: "GROQ_9", key: "gsk_abcdefghijklmnop", backendModel: "groq/new", newGroup: true };
  const r = await send(upstream, body);
  assert.equal(r.status, 400);
  assert.match(r.error, /已停用的模型/);
});

test("重新同步與換金鑰：停用中的模型留著，真的不存在的才拿掉", async () => {
  assert.deepEqual(await listDisabledModelNames(), ["old"]);
  const r = resyncNonSubModels(["paid", "old", "gone"], ["paid"], "vertex_ai/*", ["old"]);
  assert.deepEqual([r.models, r.removed], [["paid", "old"], ["gone"]]);
  assert.deepEqual(resyncNonSubModels(["old"], ["paid"], "vertex_ai/*", ["old"]).models, ["old"]);
});

test("停用的模型讀得出來；哪些軟體在用、會不會被萬用規則接走", async () => {
  const inv = await getKeyInventory();
  assert.deepEqual(inv.disabledModels, [{ modelName: "old", backends: ["groq/old"], envNames: ["GROQ_1"] }]);
  assert.equal(wildcardFor("gemini-fast", ["openrouter-*", "gemini-*"]), "gemini-*");
  assert.equal(wildcardFor("groq-fast", ["gemini-*"]), null);
  const app = (name, models) => ({ name, key: models && { models } });
  const list = [app("a", ["x"]), app("b", []), app("c", ["y"]), app("d", null), app("e", ["x-*"])];
  assert.deepEqual(appsUsing(list, "x"), ["a", "b"]);
  assert.deepEqual(appsUsing(list, "x-1"), ["b", "e"]);
});

test("免費額度：只列用供應商金鑰的模型，免費的排前面；把數與供應商由伺服器決定", async () => {
  assert.deepEqual((await listQuotaCandidates()).items.map((c) => [c.modelName, c.keyCount, c.free]), [
    ["free", 2, true],
    ["draw", 1, false],
    ["paid", 1, false],
    ["pic-image", 1, false],
  ]);
  reset({ rows: [[/INSERT INTO costscale\.quota_pools/, [{ id: 1 }]]] });
  assert.equal((await send(quota, { modelName: "free", limitRpd: 30, limitTpd: null, provider: "亂填", keyCount: 99 })).status, 200);
  assert.deepEqual(queries(/INSERT/)[0].params, ["free", "Groq", 2, 30, null]);
  reset({ rows: [[/INSERT/, []]] });
  assert.equal((await send(quota, { modelName: "free" })).status, 409);
  reset({ failOn: /INSERT/ });
  assert.equal((await send(quota, { modelName: "free" })).status, 503);
  reset();
  for (const body of [{ modelName: "wild-*" }, { modelName: "sub-claude" }, { modelName: "vertex" }, {}, { modelName: "free", limitRpd: 0 }, { modelName: "free", limitTpd: "1.5" }])
    assert.equal((await send(quota, body)).status, 400, JSON.stringify(body));
  assert.equal(queries(/INSERT/).length, 0);
});

const FORM = { action: "create", label: " 公司 ", source: "vertex", balance: "1,739.16", warn: 300, consoleUrl: "" };
const state = (known, taken) => [/AS known/, [{ known, taken }]];
test("登記贈金帳號：存得進去；重複、來源不存在、寫不進去各有說法", async () => {
  reset({ rows: [state(true, false)] });
  assert.equal((await send(credit, FORM)).status, 200);
  assert.deepEqual(queries(/INSERT/)[0].params.filter((_, i) => i !== 4), ["公司", "vertex", null, 1739.16, 300]);
  reset({ rows: [state(true, true)] });
  assert.deepEqual([(await send(credit, FORM)).status, queries(/INSERT/).length], [409, 0]);
  reset({ rows: [state(false, false)] });
  assert.deepEqual([(await send(credit, FORM)).status, queries(/INSERT/).length], [400, 0]);
  reset({ rows: [state(true, false)], failOn: /INSERT/ });
  assert.equal((await send(credit, FORM)).status, 503);
});

test("登記贈金帳號：欄位不對不寫；原本的動作仍然要有編號", async () => {
  reset({ rows: [state(true, false)] });
  for (const patch of [{ label: " " }, { source: null }, { balance: "" }, { warn: "abc" }, { consoleUrl: "javascript:alert(1)" }])
    assert.equal((await send(credit, { ...FORM, ...patch })).status, 400, JSON.stringify(patch));
  assert.equal((await send(credit, { action: "calibrate", balance: 5 })).status, 400);
  assert.equal(queries(/INSERT|UPDATE/).length, 0);
});
