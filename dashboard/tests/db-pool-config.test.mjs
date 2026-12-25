// 連線池的上限與排隊逾時可以用環境變數覆寫；設錯時用預設值，不會讓整站連不上資料庫。
import { test } from "node:test";
import assert from "node:assert/strict";
import "./fake-api.mjs";

let made;
const Original = globalThis.__FakePool;
globalThis.__FakePool = class extends Original {
  constructor(conf) {
    super(conf);
    made = conf;
  }
};
const NAMES = ["DB_POOL_MAX", "DB_POOL_TIMEOUT_MS"];
const open = async (max, timeout) => {
  [max, timeout].forEach((value, i) => {
    if (value === undefined) delete process.env[NAMES[i]];
    else process.env[NAMES[i]] = value;
  });
  const { getPool } = await import(`../lib/db/core.ts?${Math.random()}`);
  getPool();
  for (const name of NAMES) delete process.env[name];
  return [made.max, made.connectionTimeoutMillis];
};

test("沒設時用預設值；有設就用設的", async () => {
  assert.deepEqual(await open(), [10, 10_000]);
  assert.deepEqual(await open("", " "), [10, 10_000]);
  assert.deepEqual(await open("20", "5000"), [20, 5000]);
});

test("設錯時用預設值，並留下紀錄", async () => {
  const warnings = [];
  const warn = console.warn;
  console.warn = (m) => warnings.push(m);
  try {
    for (const bad of ["0", "-1", "abc", "1.5", "99999999", "Infinity"]) assert.deepEqual(await open(bad, bad), [10, 10_000], bad);
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 12);
});
