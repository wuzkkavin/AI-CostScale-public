// 不需要資料庫的檢查：db/init 的每一支 .sql，scripts/migrate.sh 的 probe() 都要有判斷條件。
// 由 dashboard 的 npm test 執行。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("db/init 的每一支 .sql 在 migrate.sh 的 probe() 都有判斷條件", () => {
  const script = fs.readFileSync(path.join(root, "scripts/migrate.sh"), "utf8").replaceAll("\r\n", "\n");
  const body = script.match(/^probe\(\) \{\n([\s\S]*?)\n\}/m)?.[1];
  assert.ok(body, "在 scripts/migrate.sh 找不到 probe() 函式");

  // 一個分支是「檔名) 條件 ;;」，條件不能是空的
  const covered = new Set(
    [...body.matchAll(/^\s*([\w.-]+\.sql)\)([\s\S]*?);;/gm)].filter((m) => m[2].trim()).map((m) => m[1]),
  );
  const missing = fs
    .readdirSync(path.join(root, "db/init"))
    .filter((name) => name.endsWith(".sql") && !covered.has(name));

  assert.deepEqual(
    missing,
    [],
    `缺少判斷條件：${missing.join("、")}。` +
      "請到 scripts/migrate.sh 的 probe() 加一行，例如「檔名.sql) T 這支新建的資料表 ;;」" +
      "（加欄位用 C 表名 欄位名）。",
  );
});
