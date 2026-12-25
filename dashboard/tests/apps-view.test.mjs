import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installHooks } from "./ts-hooks.mjs";

installHooks();
const {
  appIssues,
  changedMeta,
  connectSnippet,
  daysUntil,
  friendlyError,
  friendlyWarnings,
  gatewayDownNotice,
  keyGaps,
  limitState,
  modelCountText,
  modelState,
  normalizeTags,
  otherAmount,
  rowStatus,
} = await import("../lib/apps-view.ts");

const lim = (o = {}) => ({
  hardLimitUsd: null,
  keySpendUsd: null,
  keyMaxBudgetUsd: null,
  budgetResetAt: null,
  monthSpendUsd: null,
  ...o,
});
const sub = (o = {}) => ({
  subs: [],
  note: null,
  reviewAt: null,
  boardName: null,
  billingIds: [],
  synced: true,
  syncError: null,
  vertexPassthrough: false,
  ...o,
});
const app = (o = {}) => ({
  hasKey: true,
  limit: lim(),
  models: { allowed: ["a"], defaultModel: null, restricted: true },
  sub: sub(),
  gaps: [],
  ...o,
});
const labels = (a, gateway = ["a", "b"]) => appIssues(a, gateway, "2026-12-23").map((i) => i.label);

test("沒設上限時用本月花費，不用金鑰從建立起的累計", () => {
  assert.deepEqual(limitState(lim({ keySpendUsd: 99, monthSpendUsd: 3 })), { kind: "none", used: 3 });
});

test("有上限時用閘道的計數；讀不到計數才退回本月花費", () => {
  const s = limitState(lim({ hardLimitUsd: 10, keySpendUsd: 4, keyMaxBudgetUsd: 10, monthSpendUsd: 3 }));
  assert.equal(s.used, 4);
  assert.equal(s.pct, 40);
  assert.equal(s.over, false);
  assert.equal(s.drift, false);
  assert.equal(limitState(lim({ hardLimitUsd: 10, keyMaxBudgetUsd: 10, monthSpendUsd: 3 })).used, 3);
});

test("剛好等於上限就算已達上限；兩邊都讀不到用量時不算", () => {
  assert.equal(limitState(lim({ hardLimitUsd: 5, keySpendUsd: 5, keyMaxBudgetUsd: 5 })).over, true);
  const unknown = limitState(lim({ hardLimitUsd: 5, keyMaxBudgetUsd: 5 }));
  assert.equal(unknown.over, false);
  assert.equal(unknown.pct, null);
});

test("閘道上沒有上限、或金額不同，都是沒套上", () => {
  assert.equal(limitState(lim({ hardLimitUsd: 5, keySpendUsd: 1 })).drift, true);
  assert.equal(limitState(lim({ hardLimitUsd: 5, keySpendUsd: 1, keyMaxBudgetUsd: 6 })).drift, true);
});

test("可用模型數：有限制只算閘道上還在的，沒限制是全部", () => {
  const g = ["a", "b", "c"];
  assert.equal(modelCountText(modelState({ allowed: ["a", "gone"], defaultModel: null, restricted: true }, g)), "1 個");
  assert.equal(modelCountText(modelState({ allowed: [], defaultModel: null, restricted: false }, g)), "全部 3 個");
  assert.equal(modelCountText(modelState({ allowed: ["x-*"], defaultModel: null, restricted: true }, g)), "萬用名稱");
});

test("讀不到閘道清單時照金鑰上的名單算，不顯示成 0", () => {
  assert.equal(modelCountText(modelState({ allowed: ["a", "b"], defaultModel: null, restricted: true }, [])), "2 個");
  assert.equal(modelCountText(modelState({ allowed: [], defaultModel: null, restricted: false }, [])), "全部");
});

test("正常的軟體沒有要注意的事；讀不到的資料不會變成警告", () => {
  assert.deepEqual(labels(app()), []);
  assert.deepEqual(labels(app({ limit: null, models: null, sub: null })), []);
});

test("閘道上的金鑰跟設定比對：每一種不一致都認得出來，一致時不誤報", () => {
  const key = (o = {}) => ({ models: ["a"], maxBudgetUsd: null, ...o });
  const gaps = (hardLimitUsd, subs, k) => keyGaps({ hardLimitUsd, subs }, k);
  assert.deepEqual(gaps(null, [], key()), []);
  assert.deepEqual(gaps(5, ["sub-claude"], key({ models: ["a", "sub-claude", "sub-claude-opus"], maxBudgetUsd: 5 })), []);
  assert.deepEqual(gaps(null, [], null), ["missing"]);
  assert.deepEqual(gaps(5, [], key()), ["limit"]);
  assert.deepEqual(gaps(5, [], key({ maxBudgetUsd: 50 })), ["limit"]);
  assert.deepEqual(gaps(null, [], key({ maxBudgetUsd: 5 })), ["stale-limit"]);
  assert.deepEqual(gaps(null, [], key({ models: [] })), ["open"]);
  assert.deepEqual(gaps(null, ["sub-claude"], key({ models: ["a", "sub-claude", "sub-codex"] })), ["extra-subs"]);
  assert.deepEqual(gaps(5, [], key({ models: [] })), ["limit", "open"]);
});

test("不一致會列進要注意的事；能靠重新同步修的才給那顆按鈕", () => {
  const list = appIssues(app({ gaps: ["limit", "open"] }), ["a"], "2026-12-23");
  assert.deepEqual(list.map((i) => [i.label, i.tone, !!i.resync]), [["上限沒生效", "error", false], ["模型沒有限制", "error", true]]);
  assert.deepEqual(labels(app({ gaps: null })), []);
});

test("最急的排最前面", () => {
  const a = app({
    limit: lim({ hardLimitUsd: 5, keySpendUsd: 6, keyMaxBudgetUsd: 5 }),
    sub: sub({ syncError: "x", reviewAt: "2026-12-25" }),
  });
  assert.deepEqual(labels(a), ["已達上限", "設定沒生效", "2 天後複查"]);
});

test("有開訂閱但還沒同步才提醒；沒開訂閱不提醒", () => {
  assert.deepEqual(labels(app({ sub: sub({ subs: ["sub-claude"], synced: false }) })), ["還沒生效"]);
  assert.deepEqual(labels(app({ sub: sub({ synced: false }) })), []);
});

test("沒有任何能用的模型要提醒；讀不到閘道清單、或只開訂閱時不提醒", () => {
  const none = { models: { allowed: ["gone"], defaultModel: null, restricted: true } };
  assert.deepEqual(labels(app(none)), ["沒有模型可用"]);
  assert.deepEqual(labels(app(none), []), []);
  assert.deepEqual(labels(app({ ...none, sub: sub({ subs: ["sub-claude"] }) })), []);
});

test("複查日：八天前不提醒，當天與過期用錯誤色", () => {
  assert.deepEqual(labels(app({ sub: sub({ reviewAt: "2026-12-31" }) })), []);
  assert.deepEqual(labels(app({ sub: sub({ reviewAt: "2026-12-30" }) })), ["7 天後複查"]);
  assert.deepEqual(labels(app({ sub: sub({ reviewAt: "2026-12-23" }) })), ["今天要複查"]);
  assert.deepEqual(labels(app({ sub: sub({ reviewAt: "2026-12-20" }) })), ["複查過期 3 天"]);
  assert.equal(daysUntil("2027-01-01", "2026-12-31"), 1);
});

test("帳單標籤收頓號與全形逗號，去掉重複與空白", () => {
  assert.equal(normalizeTags(" my_shop，my_shop、 old_shop ,, "), "my_shop,old_shop");
  assert.equal(normalizeTags("  "), "");
});

// 第二組是改字之前的寫法，資料庫裡的同步錯誤還存著。
for (const [when, noLink, badReply, garbled] of [
  ["現在", "連不到閘道", "閘道回應錯誤", "閘道的回應看不懂"],
  ["改字之前存的", "連不到 LiteLLM 閘道", "LiteLLM 回應非 2xx", "LiteLLM 回應非合法 JSON"],
]) {
  test(`閘道的原文換成白話，不露出網址與 JSON（${when}）`, () => {
    const down = friendlyError(`${noLink}（http://127.0.0.1:4000）：The operation was aborted due to timeout`);
    assert.match(down, /^現在連不上閘道/);
    assert.doesNotMatch(down, /http|aborted|LiteLLM/);
    const dup = friendlyError(`${badReply}（400）：{"error":{"message":"Key with alias 'x' already exists."}}`);
    assert.match(dup, /請換一個名稱/);
    const missing = friendlyError(`閘道沒有套用成功：${badReply}（404）：{"error":{"message":"Key not found."}}`);
    assert.match(missing, /^閘道沒有套用成功：閘道上找不到/);
    assert.doesNotMatch(missing, /[{}]/);
    assert.match(friendlyError(`${badReply}（401）：{"error":"x"}`), /^閘道不接受儀表板的管理金鑰（401）/);
    assert.equal(friendlyError(`${garbled}：Unexpected token <`), "閘道沒有接受這次操作。請稍後再試一次。");
  });
}

test("lib/litellm.ts 丟出的訊息，換白話時都認得", () => {
  const src = readFileSync(new URL("../lib/litellm.ts", import.meta.url), "utf8");
  const thrown = [...src.matchAll(/new LiteLlmError\(\s*`([^`]+)`/g)].map((m) => m[1]);
  assert.ok(thrown.length >= 6);
  for (const raw of thrown) assert.match(friendlyError(raw), /^(現在連不上閘道|閘道沒有接受這次操作)/, raw);
});

test("說明做到哪一步的前後文要留著", () => {
  const s = friendlyError(
    "簽發新金鑰失敗，舊金鑰仍然有效：LiteLLM 回應非 2xx（500）：oops　另外：舊金鑰的別名已改成 x-retired-1 且改不回來，需人工處理。"
  );
  assert.match(s, /^簽發新金鑰失敗，舊金鑰仍然有效：/);
  assert.match(s, /需人工處理。$/);
  assert.equal(friendlyError("請填軟體名稱（name）"), "請填軟體名稱（name）");
});

test("多句警告逐句處理，括號裡的後果不能掉", () => {
  const w = friendlyWarnings(
    "模型白名單推送失敗：連不到 LiteLLM 閘道（http://x:4000）：timeout（這把新金鑰目前可能不受限制）；舊金鑰撤銷失敗：壞了（舊金鑰仍然有效）"
  );
  assert.equal(w.length, 2);
  assert.match(w[0], /^可用模型清單推送失敗：現在連不上閘道/);
  assert.match(w[0], /（這把新金鑰目前可能不受限制）$/);
  assert.deepEqual(friendlyWarnings(null), []);
});

test("接入資料：沒設定閘道網址時不列網址", () => {
  assert.match(connectSnippet("k", "https://gw.example.com", "m"), /https:\/\/gw\.example\.com\/v1\n/);
  assert.doesNotMatch(connectSnippet("k", null, "m"), /網址/);
  assert.doesNotMatch(connectSnippet("k", null, ""), /模型名稱/);
});

test("連不上閘道時不顯示使用中；已知的嚴重狀況照樣列出", () => {
  assert.equal(rowStatus([], false, false).label, "使用中");
  assert.deepEqual(rowStatus([], false, true), { tone: "warn", label: "看不到狀態" });
  assert.equal(rowStatus([], true, false).label, "讀不到");
  const over = { tone: "error", label: "已達上限", text: "" };
  const soon = { tone: "warn", label: "2 天後複查", text: "" };
  assert.equal(rowStatus([over, soon], false, true).label, "已達上限，另 1 項");
  // 只有提醒時，看不到狀態比較重要，不可被提醒蓋掉。
  assert.equal(rowStatus([soon], false, true).label, "看不到狀態，另 1 項");
  assert.equal(rowStatus([soon], false, false).label, "2 天後複查");
});

test("連不上與被閘道拒絕，標題不同；內文不帶網址與英文", () => {
  const down = gatewayDownNotice("連不到閘道（http://127.0.0.1:4000）：The operation was aborted due to timeout");
  assert.equal(down.title, "連不到閘道，目前看不到實際狀態");
  const denied = gatewayDownNotice('閘道回應錯誤（401）：{"error":"x"}');
  assert.equal(denied.title, "讀不到閘道的資料，目前看不到實際狀態");
  assert.match(denied.text, /401/);
  for (const n of [down, denied]) assert.doesNotMatch(n.text, /http|aborted|error/);
});

test("另一種幣別：匯率讀不到、沒填、填 0 都不換算，不會變成 0", () => {
  assert.equal(otherAmount(20, "twd", 32), 0.625);
  assert.equal(otherAmount(20, "usd", 32), 640);
  for (const rate of [null, 0, NaN]) assert.equal(otherAmount(20, "twd", rate), null);
  assert.equal(otherAmount(null, "twd", 32), null);
  assert.equal(otherAmount(0, "twd", 32), null);
});

test("編輯資料只送改過的欄位", () => {
  const before = sub({ note: "第一行\r\n第二行", reviewAt: "2026-12-25", boardName: "shop", billingIds: ["a", "b"] });
  const form = { note: "第一行\n第二行", reviewAt: "2026-12-25", boardProjectName: "shop", billingClientIds: "a, b" };
  assert.deepEqual(changedMeta(before, form), {});
  assert.deepEqual(changedMeta(before, { ...form, note: "新的" }), { note: "新的" });
  // 清空也是改動，要送出空字串，不能當成沒改。
  assert.deepEqual(changedMeta(before, { ...form, reviewAt: "", billingClientIds: "" }), { reviewAt: "", billingClientIds: "" });
  assert.deepEqual(changedMeta(sub(), { note: "", reviewAt: "", boardProjectName: " ", billingClientIds: "" }), {});
});

test("同時有別人在操作（409）的說明原樣顯示", () => {
  for (const s of [
    "這個軟體正在進行另一次操作，請等一分鐘再試。",
    "閘道上有另一把金鑰也叫「shop」，名稱不能重複，所以沒有發新金鑰。舊金鑰照常可用，不用更換。",
  ]) {
    assert.equal(friendlyError(s), s);
  }
});
