import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAppId, validateAppPatch, reactivationError } from "../lib/apps-patch.ts";

test("id 只收正整數", () => {
  assert.equal(parseAppId("12"), 12);
  for (const bad of ["1.5", "0", "-1", "", "abc", "1e3"]) assert.equal(parseAppId(bad), null, bad);
});

test("name 要是非空字串", () => {
  for (const bad of [{ name: "" }, { name: "  " }, { name: 3 }, { name: null }]) {
    assert.ok("error" in validateAppPatch(bad), JSON.stringify(bad));
  }
  assert.deepEqual(validateAppPatch({ name: " x " }), { patch: { name: "x" } });
});

test("status 只收兩種、空內容與非物件要擋", () => {
  for (const bad of [{ status: "x" }, { status: "" }, {}, null, []]) {
    assert.ok("error" in validateAppPatch(bad), JSON.stringify(bad));
  }
});

test("封存的軟體不能改回啟用", () => {
  assert.match(reactivationError("archived", "active"), /封存/);
  assert.equal(reactivationError("active", "active"), null);
  assert.equal(reactivationError("active", "archived"), null);
});
