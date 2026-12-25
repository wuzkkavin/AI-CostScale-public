// S8：信裡的儀表板連結只在有設定網址時出現。S10：登入錯誤分兩種。
import test from "node:test";
import assert from "node:assert/strict";
import { dashboardFooter, loginErrorText } from "../lib/subs-text.ts";

test("S8：沒設定儀表板網址時，整行省略、沒有任何預設網域", () => {
  assert.deepEqual(dashboardFooter(null, "/budgets"), []);
});

test("S8：有設定時用設定的網址", () => {
  assert.deepEqual(dashboardFooter("https://cost.example.com", "/apps"), ["", "儀表板：https://cost.example.com/apps"]);
});

test("S10：只有 AccessDenied 說帳號不在名單上，其他錯誤不這麼說", () => {
  assert.match(loginErrorText("AccessDenied"), /AUTH_ALLOWED_EMAILS/);
  assert.doesNotMatch(loginErrorText("OAuthCallbackError"), /AUTH_ALLOWED_EMAILS/);
  assert.doesNotMatch(loginErrorText("Configuration"), /不在可登入的名單上/);
});
