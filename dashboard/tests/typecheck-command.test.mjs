// 剛抓下來的程式沒有路由型別與 next-env.d.ts，typecheck 要先產生再檢查；CI 跑同一個指令，兩邊才不會各檢查各的。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("typecheck 會先產生路由型別，CI 用同一個指令", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(scripts.typecheck, "next typegen && tsc --noEmit");
  const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(ci, /run: npm run typecheck/);
  assert.doesNotMatch(ci, /tsc --noEmit/);
});
