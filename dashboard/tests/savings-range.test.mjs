// 訂閱省下多少：扣款要算在台北的哪個月，月初、月底、跨年都要對，而且不受執行環境的時區影響。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);

if (process.env.SAVINGS_CHILD) {
  const { reset } = await import("./fake-api.mjs");
  const { prepareValue } = createRequire(import.meta.url)("pg/lib/utils");
  // 照資料庫的做法：參數轉成文字後只留日期
  const day = (v) => prepareValue(v).slice(0, 10);
  // 金額都不同，加總就看得出算進了哪幾筆
  const charges = [
    ["2026-11-05", 1000, "auto"], ["2026-11-30", 1, "manual"], ["2026-12-01", 10, "manual"], ["2026-12-05", 2000, "auto"],
    ["2026-12-31", 100, "manual"], ["2027-01-01", 5, "manual"], ["2027-01-05", 3000, "auto"],
  ];
  const sub = { service: "Google One", tax_pct: 0, currency: "TWD", billing_cycle: "monthly", overseas: false };
  reset({
    rows: [
      [/SUM\(c\.amount_twd\)/, ([from, to]) => {
        const hit = charges.filter(([d]) => d >= day(from) && d < day(to));
        return hit.length ? [{ service: sub.service, twd: hit.reduce((s, c) => s + c[1], 0), n: hit.length }] : [];
      }],
      [/DISTINCT ON \(s\.service\)/, ([from]) => {
        const last = charges.filter(([d, , source]) => source === "auto" && d < day(from)).at(-1);
        return last ? [{ ...sub, fee: last[1] }] : [];
      }],
      [/FROM costscale\.subscriptions WHERE status/, [{ ...sub, fee: 9999 }]],
    ],
  });
  const db = await import("../lib/db.ts");
  const { resolveRange } = await import("../lib/range.ts");
  const fee = async (params, now) => {
    const real = Date.now;
    if (now) Date.now = () => Date.parse(now);
    const r = resolveRange(params);
    Date.now = real;
    return (await db.getSubscriptionSavings(new Date(r.from), new Date(r.to), 32))[0].feeTwd;
  };
  // 台北 2027-01-01 04:00，UTC 還在前一年
  const newYear = "2026-12-31T20:00:00Z";
  const out = {
    "12 月": await fee({ range: "last" }, newYear),
    "1 月": await fee({}, newYear),
    "11 月": await fee({ from: "2026-11-01", to: "2026-11-30" }),
    "只看 12/31": await fee({ from: "2026-12-31", to: "2026-12-31" }),
    "只看 1/1": await fee({ from: "2027-01-01", to: "2027-01-01" }),
    "跨年兩天": await fee({ from: "2026-12-31", to: "2027-01-01" }),
    "12/6 起，扣款日隔天": await fee({ from: "2026-12-06", to: "2026-12-10" }),
    "12/2 到 12/4，沒有扣款": await fee({ from: "2026-12-02", to: "2026-12-04" }),
  };
  process.stdout.write(JSON.stringify(out));
} else {
  const expected = {
    "12 月": 2110,
    "1 月": 3005,
    "11 月": 1001,
    "只看 12/31": 100,
    "只看 1/1": 5,
    "跨年兩天": 105,
    // 區間內沒有扣款：用開始之前最近一次自動扣款的月費
    "12/6 起，扣款日隔天": 2000,
    "12/2 到 12/4，沒有扣款": 1000,
  };
  for (const TZ of ["UTC", "Asia/Taipei"]) {
    test(`訂閱月費算在台北的那個月（執行環境 ${TZ}）`, async () => {
      const env = { ...process.env, TZ, SAVINGS_CHILD: "1", NODE_TEST_CONTEXT: "" };
      const { stdout } = await promisify(execFile)(process.execPath, [self], { env, windowsHide: true });
      assert.deepEqual(JSON.parse(stdout), expected);
    });
  }
}
