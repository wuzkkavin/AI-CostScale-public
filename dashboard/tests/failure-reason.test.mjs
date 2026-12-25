import { test } from "node:test";
import assert from "node:assert/strict";
import { describeFailure, maskSensitive, requestFailure } from "../lib/failure-reason.ts";

// 全部是假的值
const SECRETS = [
  ["sk- 開頭", "Incorrect API key provided: sk-proj-FAKEfake1234. Check it", ["sk-", "FAKEfake1234"]],
  ["供應商打過星號的 sk-", "Incorrect API key provided: sk-ab*****cdEF.", ["sk-ab", "cdEF"]],
  ["沒有前綴但打過星號", "Incorrect API key provided: abcd*******wxyz", ["abcd", "wxyz"]],
  ["AIza 開頭", "API key AIzaSyFAKEfake_123-456 not valid", ["AIza", "FAKEfake"]],
  ["Bearer", "headers: Authorization: Bearer abc.def-FAKE end", ["abc.def", "FAKE"]],
  ["Bearer 在 JSON 裡", '{"Authorization": "Bearer abc.def-FAKE"}', ["abc.def"]],
  ["Basic", "Authorization: Basic dXNlcjpwYXNz", ["dXNlcjpwYXNz"]],
  ["網址帶帳密", "connect https://user:p4ss@api.example.test/v1 failed", ["user", "p4ss", "example.test"]],
  ["資料庫連線字串", "postgresql://admin:p4ss@db:5432/main refused", ["admin", "p4ss", "db:5432"]],
  ["網址查詢參數裡的金鑰", "POST https://x.example.test/m?key=FAKE123 500", ["FAKE123"]],
  ["Passed in", "Malformed API Key passed in. Ensure Key has `Bearer ` prefix. Passed in: myplainkey", ["myplainkey"]],
  ["Received", "Virtual Key expected. Received=plainvalue1, expected to start with 'sk-'.", ["plainvalue1"]],
  ["api_key=", "bad config api_key='plain-value-9' here", ["plain-value-9"]],
  ["金鑰雜湊", "Key Hash (Token) =" + "8a7f".repeat(16), ["8a7f8a7f"]],
  ["信箱", "contact some.one+x@mail.example.com now", ["some.one", "example.com"]],
  ["內部 IP", "Connect call failed ('172.18.0.5', 8317)", ["172.18", "8317"]],
  ["IPv6", "connect ECONNREFUSED ::1:4000", ["::1", "4000"]],
  ["容器名稱加埠", "Cannot connect to host sub-bridge:8317 ssl:default", ["sub-bridge", "8317"]],
  ["host 後面的名稱", 'could not translate host name "maindb" to address', ["maindb"]],
  ["查不到主機", "getaddrinfo ENOTFOUND maindb", ["maindb"]],
  ["localhost", "connect to localhost failed", ["localhost"]],
  ["內部網域", "gateway svc.cluster.internal down", ["cluster"]],
  ["路徑", 'File "/app/litellm/main.py", line 3; C:\\Users\\someone\\x.py', ["litellm", "someone"]],
  ["專案代號", "Publisher model projects/my-proj-123/locations/x not found", ["my-proj-123"]],
  ["專案編號", "API has not been used in project 123456789 before", ["123456789"]],
  ["組織代號", "Rate limit for organization org-Abc123 reached", ["Abc123"]],
  ["對話內容", 'Invalid messages: [{"role":"user","content":"我的秘密問題"}]', ["秘密"]],
  ["對話內容（單引號）", "1 validation error {'input': '我的秘密問題', 'x': 1}", ["秘密"]],
  ["跨行", "first\nAuthorization: Bearer\n  abc.def-FAKE", ["abc.def"]],
];

for (const [name, raw, leaks] of SECRETS) {
  test(`遮罩：${name}`, () => {
    const out = requestFailure("400", raw, raw);
    for (const leak of leaks) {
      assert.ok(raw.includes(leak), `測試寫錯：原文沒有 ${leak}`);
      for (const v of [maskSensitive(raw), out.reason, out.code, out.message, describeFailure(null, null, raw).text]) {
        assert.ok(!v.includes(leak), `漏出 ${leak}：${v}`);
      }
    }
  });
}

test("先遮再截短：金鑰跨過截斷點也不會漏", () => {
  const raw = "x ".repeat(115) + "sk-FAKEfakeFAKEfake1234567890";
  assert.ok(!requestFailure("500", null, raw).message.includes("sk-"));
  assert.ok(!describeFailure(null, null, "y ".repeat(18) + "sk-FAKEfake").text.includes("sk-"));
});

test("一般訊息原樣保留", () => {
  for (const s of ["Rate limit reached for gpt-5.6-terra: 60 requests per min", "The model gemini-3.1-pro-preview is overloaded at 12:30:05", "Budget has been exceeded! Current cost: 20.1, Max budget: 20.0", ""]) {
    assert.equal(maskSensitive(s), s);
  }
  assert.equal(maskSensitive(null), "");
});

test("白話原因：先看訊息內容，再看代碼", () => {
  const text = (...a) => describeFailure(...a).text;
  assert.equal(text("429", "BudgetExceededError", "x"), "超過每月硬上限，閘道擋下（429）");
  assert.equal(text("429", null, "Budget has been exceeded!"), "超過每月硬上限，閘道擋下（429）");
  assert.equal(text("429", null, "slow down"), "供應商：用量太快被擋（429）");
  assert.equal(text("429", null, "gemini quota"), "Gemini 用量太快被擋（429）");
  assert.equal(text("401", null, "Virtual Key expected. Received=abc"), "軟體還在用供應商金鑰，要換成軟體金鑰（401）");
  assert.equal(text("401", null, "nope"), "驗證失敗（401）");
  assert.equal(text("503", null, "nope"), "供應商錯誤（503）");
  assert.equal(text(null, null, null), "失敗（沒有錯誤訊息）");
});

test("請求詳細：代碼、認不得的原因、沒有記錄", () => {
  assert.deepEqual(requestFailure("404", "NotFoundError", "no such model"), {
    reason: "找不到這個模型，名稱打錯或已經下架（404）", code: "404 · NotFoundError", message: "no such model",
  });
  assert.equal(requestFailure("418", null, "teapot").reason, "其他原因，看下面的原始訊息");
  assert.deepEqual(requestFailure(null, null, null), { reason: "閘道沒有記下原因", code: "", message: "" });
});

test("大屏與請求紀錄：同一個代碼說法相同，不露出英文原文", () => {
  const BY_CODE = {
    "400": "送出的內容不符合這個模型的規定（400）",
    "403": "這把金鑰沒有權限用這個模型（403）",
    "404": "找不到這個模型，名稱打錯或已經下架（404）",
    "408": "等太久沒有回應（408）",
    "413": "一次送出的內容太長（413）",
    "422": "送出的內容格式不對（422）",
  };
  for (const [code, words] of Object.entries(BY_CODE)) {
    const raw = [code, "SomeError", "model `x` not found"];
    assert.deepEqual(describeFailure(...raw), { level: "warn", text: words, known: true });
    assert.equal(requestFailure(...raw).reason, words);
  }
  // 訊息內容比代碼優先，沒有對照的代碼照舊給片段
  assert.equal(describeFailure("400", null, "Budget has been exceeded!").text, "超過每月硬上限，閘道擋下（429）");
  assert.deepEqual(describeFailure("418", null, "teapot"), { level: "warn", text: "teapot", known: false });
});
