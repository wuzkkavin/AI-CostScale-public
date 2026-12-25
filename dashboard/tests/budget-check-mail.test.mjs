// 通知信寄失敗：下次要再寄；寄成功之後不可重寄；沒設定寄信的安裝不算失敗。
import { test } from "node:test";
import assert from "node:assert/strict";
import { fake, reset, req } from "./fake-api.mjs";

const check = await import("../app/api/budgets/check/route.ts");
const HOUR = 3_600_000;
let now, tables, pool, markFails;

/** 告警紀錄表的替身：沒有就新增；有了就照 SQL 的條件決定能不能重新占位。 */
const claim = (name, keyLength, retryAt) => (p) => {
  const key = p.slice(0, keyLength).join("|");
  const row = tables[name].get(key);
  if (row) {
    const canRetry = p[retryAt] && row.emailed_at === null && (row.email_error !== null || now - row.fired_at > 6 * HOUR);
    if (!canRetry) return [];
    Object.assign(row, { fired_at: now, email_error: null });
    return [{ id: row.id }];
  }
  const id = tables[name].size + 1;
  tables[name].set(key, { id, fired_at: now, emailed_at: null, email_error: null });
  return [{ id }];
};
const mark = (name) => ([id, error]) => {
  if (markFails) throw new Error("寫不進去");
  Object.assign([...tables[name].values()].find((r) => r.id === id), { emailed_at: error === null ? now : null, email_error: error });
  return [];
};

function world(kind) {
  now = 1_000_000 * HOUR;
  markFails = false;
  tables = { budget: new Map(), spike: new Map() };
  pool = { id: 5, label: "帳號甲", billing_source: "x", anchor: 100, anchor_day: "2026-12-01", warn: 50, enabled: true, alerted_at: null, alert_error: null, grants: null, used: 80, other_ccy: 0, burn: 80, burn_days: 2 };
  reset({
    rows: [
      [/INSERT INTO costscale\.budget_alerts/, claim("budget", 3, 6)],
      [/INSERT INTO costscale\.spike_alerts/, claim("spike", 2, 5)],
      [/UPDATE costscale\.budget_alerts/, mark("budget")],
      [/UPDATE costscale\.spike_alerts/, mark("spike")],
      [/UPDATE costscale\.credit_pools[\s\S]*RETURNING id/, ([, sending, retry]) => {
        const free = pool.alerted_at === null ||
          (retry && pool.alert_error !== null && (pool.alert_error !== sending || now - pool.alerted_at > 6 * HOUR));
        if (!free) return [];
        Object.assign(pool, { alerted_at: now, alert_error: sending });
        return [{ id: 5 }];
      }],
      [/UPDATE costscale\.credit_pools/, ([, error]) => {
        if (markFails) throw new Error("寫不進去");
        Object.assign(pool, { alerted_at: now, alert_error: error });
        return [];
      }],
      [/FROM costscale\.budgets b/, kind === "預算" ? [{ id: 1, scope: "global", app_id: null, label: null, monthly_limit: 50, warn_pct: 80, critical_pct: 95, include_gcp: false, enabled: true }] : []],
      [/GROUPING SETS/, [{ grp: "total", name: null, spend: 60 }, { grp: "key", name: "k9", spend: 60 }]],
      [/FROM costscale\.credit_pools/, () => (kind === "贈金" ? [{ ...pool }] : [])],
      [/FROM costscale\.settings/, [{ key: "spike_min_usd", value: "5" }]],
      [/spike_alerts sa/, () => (kind === "暴增" ? [{ id: 9, name: "app-nine", today: 20, baseline: 1, alerted: tables.spike.size > 0 }] : [])],
    ],
  });
}
/** 跑一次檢查，回「寄出幾封、failed」；跑完時間往前一小時。 */
const run = async () => {
  fake.mails.length = 0;
  const res = await check.POST(req("POST", "/x", { token: "test-cron-token" }));
  assert.equal(res.status, 200);
  const body = await res.json();
  now += HOUR;
  return { sent: fake.mails.length, failed: body.failed, body };
};
const brief = ({ sent, failed }) => [sent, failed];

for (const kind of ["預算", "贈金", "暴增"]) {
  test(`${kind}：寄信失敗要算失敗，下次再寄；寄成功之後不再寄`, async () => {
    world(kind);
    fake.mailError = "寄信主機連不到";
    for (let i = 0; i < 2; i++) {
      const r = await run();
      assert.deepEqual(brief(r), [0, 1]);
      assert.match(r.body.failures[0].error, /通知信沒有寄出去，下次檢查會再寄：寄信主機連不到/);
    }
    fake.mailError = null;
    assert.deepEqual(brief(await run()), [1, 0]);
    for (let i = 0; i < 10; i++) assert.deepEqual(brief(await run()), [0, 0]);
  });

  test(`${kind}：信寄出了但紀錄寫不進去，不會每小時重寄；6 小時後最多再寄一封`, async () => {
    world(kind);
    markFails = true;
    const first = await run();
    assert.deepEqual(brief(first), [1, 1]);
    assert.match(first.body.failures[0].error, /已經寄出，但沒有記下來/);
    markFails = false;
    const later = [];
    for (let i = 0; i < 12; i++) later.push((await run()).sent);
    assert.deepEqual(later.slice(0, 5), [0, 0, 0, 0, 0]);
    assert.equal(later.reduce((a, b) => a + b, 0), 1);
  });

  test(`${kind}：沒設定寄信或沒有收件人時，只記一次、不算失敗`, async () => {
    for (const name of ["SMTP_HOST", "ALERT_EMAIL_TO"]) {
      const saved = process.env[name];
      process.env[name] = "";
      try {
        world(kind);
        const field = { 預算: "fired", 贈金: "creditFired", 暴增: "spikeFired" }[kind];
        const counts = [];
        for (let i = 0; i < 9; i++) {
          const r = await run();
          assert.deepEqual(brief(r), [0, 0]);
          counts.push(r.body[field].length);
        }
        assert.deepEqual(counts, [1, 0, 0, 0, 0, 0, 0, 0, 0]);
      } finally {
        process.env[name] = saved;
      }
    }
  });
}

test("占位紀錄寫不進去時不寄信，並算失敗", async () => {
  for (const kind of ["預算", "贈金", "暴增"]) {
    world(kind);
    fake.failOn = /INSERT INTO costscale\.(budget|spike)_alerts|UPDATE costscale\.credit_pools/;
    assert.deepEqual(brief(await run()), [0, 1]);
    fake.failOn = null;
    assert.deepEqual(brief(await run()), [1, 0]);
  }
});
