// lib/db.ts 只做轉出，實作在 lib/db/。這裡守住拆檔的幾個條件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../lib/db/", import.meta.url);
const names = readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3));
const source = new Map(names.map((n) => [n, readFileSync(new URL(n + ".ts", dir), "utf8")]));
const facade = readFileSync(new URL("../lib/db.ts", import.meta.url), "utf8");
const depsOf = (n) => [...source.get(n).matchAll(/from "\.\/([\w-]+)"/g)].map((m) => m[1]);

test("lib/db 各檔之間沒有循環引用，也不反向引用轉出口", () => {
  const done = new Set();
  const visit = (n, path) => {
    assert.ok(!path.includes(n), `循環引用：${[...path, n].join(" -> ")}`);
    if (done.has(n)) return;
    depsOf(n).forEach((d) => visit(d, [...path, n]));
    done.add(n);
  };
  names.forEach((n) => visit(n, []));
  for (const n of names) assert.doesNotMatch(source.get(n), /from "(@\/lib\/db|\.\.\/db)["/]/, n);
});

test("連線池只在 core.ts 建立", () => {
  assert.deepEqual(names.filter((n) => source.get(n).includes("new Pool(")), ["core"]);
});

test("lib/db 的每個檔都從 lib/db.ts 轉出", () => {
  for (const n of names) assert.ok(facade.includes(`from "./db/${n}";`), n);
});

test("單檔不超過 900 行", () => {
  for (const [n, s] of source) assert.ok(s.split("\n").length - 1 <= 900, n);
});
