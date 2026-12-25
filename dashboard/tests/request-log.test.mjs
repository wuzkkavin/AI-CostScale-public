// 請求紀錄的查詢：排序在資料庫做、順序固定、錯誤訊息離開伺服器前已經遮好。
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

process.env.DATABASE_URL = "postgres://x:x@127.0.0.1:1/x";
globalThis.calls = [];
globalThis.listRows = [];
installHooks({
  stubs: {
    pg: `class Pool { on() {} async query(text, params) { globalThis.calls.push({ text, params });
      return { rows: text.includes("pick AS") ? globalThis.listRows : text.includes("COUNT(*)::int AS n FROM base") ? [{ n: 2 }] : [] }; } }
      export { Pool }; export default { Pool };`,
  },
});
const { getRequestLog, sanitizeRequestFilters } = await import("../lib/db/requests.ts");
const from = new Date("2026-12-01T00:00:00Z");
const to = new Date("2026-12-31T00:00:00Z");
const listQuery = async (raw) => {
  globalThis.calls.length = 0;
  const log = await getRequestLog(from, to, sanitizeRequestFilters(raw));
  return { log, ...globalThis.calls.find((c) => c.text.includes("pick AS")) };
};

test("排序參數：只認得 spend，其他一律照時間", () => {
  assert.equal(sanitizeRequestFilters({ sort: "spend" }).sort, "spend");
  for (const sort of [undefined, "", "time", "SPEND", "spend; DROP TABLE x"]) {
    assert.equal(sanitizeRequestFilters({ sort }).sort, "time");
  }
});

test("依花費排序在資料庫做，同額時用時間與編號決定先後", async () => {
  const { text, params } = await listQuery({ sort: "spend", page: "3", status: "failure" });
  const orders = [...text.matchAll(/ORDER BY (b\.[^\n)]+)/g)].map((m) => m[1].trim());
  assert.deepEqual(orders, Array(2).fill("b.spend DESC, b.t DESC, b.request_id DESC"));
  assert.ok(text.indexOf("ORDER BY b.spend") < text.indexOf("LIMIT $4::int OFFSET $5::int"), "先排序再取一頁");
  assert.deepEqual(params.slice(2), ["failure", 50, 100]);
});

test("預設照時間排，最後用編號決定先後", async () => {
  const { text } = await listQuery({});
  assert.match(text, /ORDER BY b\.t DESC, b\.request_id DESC\s+LIMIT/);
  assert.doesNotMatch(text, /ORDER BY b\.spend/);
});

test("失敗的請求帶白話原因，原始訊息已遮好；成功的沒有", async () => {
  const row = { request_id: "a", t: from, app_name: "x", model_group: "g", model: "m", spend: 0, tags: [], reasoning_tokens: null };
  globalThis.listRows = [
    { ...row, status: "failure", error_code: "401", error_class: "AuthenticationError", error_message: "bad key sk-FAKEfake1234 at http://10.0.0.5:4000/v1" },
    { ...row, request_id: "b", status: "success", error_code: null, error_class: null, error_message: null },
  ];
  const { log } = await listQuery({});
  assert.equal(log.error, null);
  assert.deepEqual(log.rows[0].failure, {
    reason: "驗證失敗（401）", code: "401 · AuthenticationError", message: "bad key 〔金鑰〕 at 〔網址〕",
  });
  assert.equal(log.rows[1].failure, null);
  assert.doesNotMatch(JSON.stringify(log), /sk-FAKE|10\.0\.0\.5/);
});
