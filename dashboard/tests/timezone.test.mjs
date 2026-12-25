// 結果不可以跟著執行環境的時區變：同一段程式用三個時區各跑一次，輸出要完全相同。
// 假資料庫照真的驅動程式的規則處理日期：參數用 pg 自己的轉換，不帶時區的欄位照當地時間解讀。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);

if (process.env.TZ_CHILD) {
  const { fake, reset } = await import("./fake-api.mjs");
  const require = createRequire(import.meta.url);
  const { prepareValue } = require("pg/lib/utils");
  const { types } = require("pg/lib/index.js");
  const TIMESTAMP = 1114;
  const TIMESTAMPTZ = 1184;
  /** 資料庫裡的 UTC 時間；查詢有沒有先轉成帶時區的，決定驅動程式怎麼解讀。 */
  const dbTime = (sql, column, utc) =>
    new RegExp(`AT TIME ZONE 'UTC'\\)\\s+AS ${column}`).test(sql)
      ? types.getTypeParser(TIMESTAMPTZ)(`${utc}+00`)
      : types.getTypeParser(TIMESTAMP)(utc);

  const from = new Date("2026-11-30T16:00:00Z");
  const to = new Date("2026-12-31T16:00:00Z");
  const project = (repo, extra) => ({ repo, name: repo, description: "", html_url: "", created: "2026-01-01", synced_at: new Date(0), ...extra });
  reset({
    rows: [
      [/FROM costscale\.fx_rates/, (_, sql) => [{ rate: "32", source: "s", day: /to_char\(day/.test(sql) ? "2026-12-12" : types.getTypeParser(1082)("2026-12-12") }]],
      [/user_api_key_alias'.*AS alias/, (_, sql) => [{ alias: "a", calls: 1, tokens: 1, usd: 1, last_at: dbTime(sql, "last_at", "2026-12-11 16:30:00") }]],
      [/GROUP BY model_id/, (_, sql) => [{ model_id: "m", last_success: dbTime(sql, "last_success", "2026-12-11 16:30:00"), last_failure: null }]],
      [/FROM costscale\.board_github/, [
        project("done-same-day", { status_json: { status: "done", cycles: [{ start: "2026-01-01", end: "2026-12-12" }] }, last_activity: "2026-12-12" }),
        project("done-next-day", { status_json: { status: "done", cycles: [{ start: "2026-01-01", end: "2026-12-12" }] }, last_activity: "2026-12-13" }),
      ]],
      [/FROM costscale\.board_cards/, ["2026-12-12 10:00", "2026/12/12", "2026-12-12T10:00:00+08:00", "2026-12-12"].map((updated_at, i) => (
        { id: `c${i}`, source: "pushed", name: `c${i}`, status: "planned", category: "", raw: {}, updated_at }))],
      [/FROM costscale\.subscriptions/, []],
    ],
  });

  const db = await import("../lib/db.ts");
  const { getUsageByDeployment } = await import("../lib/keys.ts");
  const { viewStatus } = await import("../lib/board-merge.ts");
  const out = { fxDay: (await db.getFxRate()).day };
  out.unattributed = (await db.getUnattributedUsage(from, to)).retired[0].lastAt;
  out.deployment = [...(await getUsageByDeployment()).values()][0].lastSuccessAt;
  await db.getUsageSummary(from, to);
  await db.getSpendTrend(from, new Date("2026-12-01T16:00:00Z"), 32);
  await db.getSubscriptionSavings(from, to, 32);
  out.board = (await db.getBoardData()).projects.map((p) => [p.name, p.status, p.sortKey]).sort();
  const view = (lastActivity) =>
    viewStatus({ status: "done", cycles: [{ start: "", end: "2026-12-12" }] }, { name: "x", description: "", created: "", lastActivity, override: null, categoryMap: {} }).status;
  out.view = [view("2026-12-12"), view("2026-12-13")];
  // 帶時區的欄位（timestamptz）收到什麼時區的寫法都是同一刻；不帶時區的欄位與日期只看字面。
  out.params = fake.log
    .filter((q) => /"startTime" [<>]|::date/.test(q.sql))
    .map((q) => [q.sql.replace(/\s+/g, " ").trim().slice(0, 60), (q.params ?? []).map((v) => prepareValue(v))]);
  process.stdout.write(JSON.stringify(out));
} else {
  const run = async (TZ) => {
    const env = { ...process.env, TZ, TZ_CHILD: "1", NODE_TEST_CONTEXT: "" };
    const { stdout } = await promisify(execFile)(process.execPath, [self], { env, windowsHide: true });
    return JSON.parse(stdout);
  };
  const [utc, taipei, newYork] = await Promise.all(["UTC", "Asia/Taipei", "America/New_York"].map(run));

  test("UTC 環境的結果是對的", () => {
    assert.equal(utc.fxDay, "2026-12-12");
    assert.deepEqual([utc.unattributed, utc.deployment], ["2026-12-11T16:30:00.000Z", "2026-12-11T16:30:00.000Z"]);
    assert.deepEqual(utc.view, ["done", "in-progress"]);
    assert.ok(utc.params.length >= 5);
  });
  for (const [name, other] of [["台灣", taipei], ["紐約", newYork]]) {
    test(`執行環境在${name}時區，結果與 UTC 完全相同`, () => assert.deepEqual(other, utc));
  }
}
