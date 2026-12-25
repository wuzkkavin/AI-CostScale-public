// 「金鑰與模型」頁的判斷：金鑰狀態、停用日、每個模型名稱收成一筆、單價顯示。
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

installHooks();
const view = await import("../lib/keys-view.ts");
const { priceView, showPrice, tidyPrice } = await import("../lib/keys-price.ts");
const { quotaPatch } = await import("../lib/keys-quota.ts");
const { matchesQuery } = await import("../lib/keys-search.ts");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const used = { lastSuccessAt: new Date(), totalFailures: 0 };
const dep = (modelName, backendModel, more = {}) => ({
  modelName,
  backendModel,
  deploymentId: "id",
  inputPerMTok: null,
  outputPerMTok: null,
  effInputPerMTok: 1,
  effOutputPerMTok: 2,
  pricing: "payg",
  ...more,
});
const row = (envName, deployments, more = {}) => ({ envName, tail: "ab12", deployments, usage: used, ...more });
const on = { gatewayDown: false, usageUnknown: false };
const good = { provider: "gemini", ok: true, count: 1, models: ["a"], error: null };
const bad = (error) => ({ provider: "gemini", ok: false, count: 0, models: [], error });
const meta = (id, more = {}) => ({ id, label: "", group: "文字", tags: [], stage: "", expires: "", expiresFrom: "", ...more });

test("金鑰狀態：依嚴重程度取第一個", () => {
  const k = row("K", [dep("m", "gemini/a")]);
  const label = (r, e, o = on) => view.keyState(r, e, o).label;
  assert.equal(label(k, good), "正常");
  assert.equal(label({ ...k, tail: "lder" }, bad("HTTP 401 x")), "還沒填金鑰");
  assert.equal(label(k, bad("HTTP 401 x")), "已失效");
  assert.equal(label(k, bad("HTTP 400 API key not valid")), "已失效");
  assert.equal(label(k, good, { ...on, gatewayDown: true }), "看不出來");
  assert.equal(label(row("K", [dep("m", "gemini/a", { deploymentId: null })]), good), "還沒生效");
  assert.equal(label({ ...k, usage: { lastSuccessAt: null, totalFailures: 3 } }, good), "從沒成功過");
  assert.equal(label({ ...k, usage: { lastSuccessAt: null, totalFailures: 0 } }, null), "還沒用過");
});

test("逾時、限流、連不上不可以說成金鑰失效", () => {
  const k = row("K", [dep("m", "gemini/a")]);
  for (const e of ["HTTP 429 slow down", "HTTP 503 ", "timed out", null]) {
    assert.equal(view.keyState(k, bad(e), on).label, "這次沒檢查到");
  }
});

test("用量讀不到時，不可以說成還沒用過", () => {
  const k = row("K", [dep("m", "gemini/a")], { usage: { lastSuccessAt: null, totalFailures: 0 } });
  assert.equal(view.keyState(k, null, { gatewayDown: false, usageUnknown: true }).label, "看不出來");
  assert.equal(view.keyState(k, good, { gatewayDown: false, usageUnknown: true }).label, "正常");
});

const data = {
  fetchedAt: new Date(),
  error: null,
  keys: { K1: bad("HTTP 401 x"), K2: { ...good, models: ["a", "b", "c", "img"] } },
  providers: {
    gemini: {
      count: 4,
      models: ["a", "b", "c", "img"],
      meta: {
        a: meta("a", { expires: day(30), expiresFrom: "openrouter" }),
        b: meta("b", { expires: day(400) }),
        c: meta("c"),
        img: meta("img", { group: "生圖" }),
      },
    },
  },
};

test("停用日取最早的那一個；沒有清單時不能說沒有停用日", () => {
  const e = view.keyExpiry(row("K2", [dep("late", "gemini/b"), dep("early", "gemini/a"), dep("lost", "gemini/zzz")]), data);
  assert.deepEqual(e, { gone: ["lost"], first: { modelName: "early", date: day(30), soon: true }, known: true });
  assert.equal(view.keyExpiry(row("K1", [dep("m", "gemini/a")]), data).known, false);
  assert.equal(view.keyExpiry(row("沒抓過", [dep("m", "gemini/a")]), data).known, false);
});

test("同一個模型名稱的多把金鑰收成一筆，其中一把失效不影響判斷", () => {
  const facts = view.modelFacts([row("K1", [dep("m", "gemini/a")]), row("K2", [dep("m", "gemini/a")])], data);
  assert.equal(facts.size, 1);
  const f = facts.get("m");
  assert.equal(f.backends.length, 1);
  assert.equal(f.backends[0].present, true);
  assert.equal(f.entry.ok, true);
  assert.equal(view.backendState(f.backends[0]).label, "快要停用");
});

test("同一個名稱打到不同模型時，兩個都要看得到", () => {
  const f = view.modelFacts([row("K2", [dep("m", "gemini/a"), dep("m", "gemini/b")])], data).get("m");
  assert.deepEqual(f.backends.map((b) => b.backendModel), ["gemini/a", "gemini/b"]);
});

test("閘道只載入其中一把時，單價用載入的那一把", () => {
  const f = view
    .modelFacts([row("K1", [dep("m", "gemini/a", { effInputPerMTok: null })]), row("K2", [dep("m", "gemini/a")])], data)
    .get("m");
  assert.equal(f.deployment.effInputPerMTok, 1);
});

test("模型狀態：下架與快停用要處理，其餘不用", () => {
  const s = (backendModel, present, m = null) => view.backendState({ backendModel, present, meta: m });
  assert.equal(s("gemini/x", false).todo, true);
  assert.equal(s("gemini/a", true, meta("a", { expires: day(30) })).todo, true);
  assert.equal(s("gemini/b", true, meta("b", { expires: day(400) })).todo, false);
  assert.equal(s("gemini/*", null).label, "萬用規則，不判斷");
  assert.equal(s("gemini/a", null).label, "還沒檢查");
  assert.equal(s("gemini/a", true, meta("a", { stage: "preview" })).detail, "預覽版");
});

test("替代模型：同一類排前面，其他類接在後面", () => {
  const f = view.modelFacts([row("K2", [dep("m", "gemini/c")])], data).get("m");
  assert.deepEqual(view.candidatesFor(data, f).map((c) => c.id), ["a", "b", "c", "img"]);
  assert.deepEqual(view.candidatesFor(data, { ...f, entry: null }), []);
});

test("單價：0／0 不是訂閱就要警告，尾數要收掉", () => {
  const p = (more) => priceView({ inputPerMTok: null, effInputPerMTok: 1, effOutputPerMTok: 2, pricing: "payg", ...more });
  assert.deepEqual(p({}), { kind: "ok", input: "1.00", output: "2.00", custom: false });
  assert.equal(p({ effInputPerMTok: null }).kind, "unknown");
  assert.equal(p({ effInputPerMTok: 0, effOutputPerMTok: 0 }).kind, "zero");
  assert.equal(p({ effInputPerMTok: 0, effOutputPerMTok: 0, pricing: "subscription" }).kind, "subscription");
  assert.equal(p({ inputPerMTok: 1 }).custom, true);
  assert.equal(tidyPrice(0.0000001 * 1_000_000), "0.1");
  assert.equal(tidyPrice(0.09999999999999999), "0.1");
});

test("搜尋模型：不分大小寫，每一段都要符合，空白等於全部", () => {
  const t = "Opus5.5 anthropic/claude-opus-5-5";
  assert.equal(matchesQuery("", t), true);
  assert.equal(matchesQuery("  ", t), true);
  assert.equal(matchesQuery("OPUS", t), true);
  assert.equal(matchesQuery("5-5 opus", t), true);
  assert.equal(matchesQuery("opus gemini", t), false);
});

test("免費額度：只送改過的欄位", () => {
  const before = { limitRpd: 1500, limitTpd: null, keyCount: 4 };
  assert.deepEqual(quotaPatch(before, { limitRpd: 777, limitTpd: null, keyCount: 4 }, false), { limitRpd: 777 });
  // 清空也是改動，要送 null，不是略過。
  assert.deepEqual(quotaPatch(before, { limitRpd: null, limitTpd: null, keyCount: 4 }, false), { limitRpd: null });
  assert.equal(quotaPatch(before, { ...before }, false), null);
  // 未確認的預設值原樣儲存＝確認過，仍要送出一個欄位讓後端記下來。
  assert.deepEqual(quotaPatch(before, { ...before }, true), { limitRpd: 1500 });
  assert.deepEqual(quotaPatch(before, { ...before, limitTpd: 9 }, true), { limitTpd: 9 });
});

test("單價顯示：千分位、至少兩位小數，更細的不四捨五入", () => {
  assert.equal(showPrice(1250), "1,250.00");
  assert.equal(showPrice(1.5), "1.50");
  assert.equal(showPrice(0.075), "0.075");
  assert.equal(showPrice(0.16999999999999998), "0.17");
  assert.equal(showPrice(0), "0.00");
});
