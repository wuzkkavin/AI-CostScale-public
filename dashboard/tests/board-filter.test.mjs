import { test } from "node:test";
import assert from "node:assert/strict";
import { filterBoard } from "../lib/board-filter.ts";

const card = (name, status, category, stale = false) => ({
  name,
  title: name,
  summary: "",
  status,
  category,
  tags: [],
  stale,
});
const projects = [
  card("alpha", "in-progress", "工具", true),
  card("beta", "in-progress", "網站", true),
  card("gamma", "done", "網站"),
];
const base = { search: "", status: "all", category: "all", attention: null };
const names = (r) => r.list.map((p) => p.name);

test("B4 「需要注意」要和搜尋字、狀態、分類一起套用", () => {
  const attention = (p) => p.stale;
  assert.deepEqual(names(filterBoard(projects, { ...base, attention, search: "bet" })), ["beta"]);
  assert.deepEqual(names(filterBoard(projects, { ...base, attention, status: "done" })), []);
  assert.deepEqual(names(filterBoard(projects, { ...base, attention, category: "工具" })), ["alpha"]);
});

test("B4 選的分類在新狀態下不存在時，重設為全部分類", () => {
  const r = filterBoard(projects, { ...base, status: "done", category: "工具" });
  assert.equal(r.category, "all");
  assert.deepEqual(names(r), ["gamma"]);
});

test("B4 分類還在時保留選取，各區計數跟清單一致", () => {
  const r = filterBoard(projects, { ...base, category: "網站" });
  assert.equal(r.category, "網站");
  assert.deepEqual(names(r), ["beta", "gamma"]);
  assert.equal(r.byStatus.length, 3);
  assert.equal(r.searched.length, 3);
  assert.deepEqual(r.categories, [
    ["工具", 1],
    ["網站", 2],
  ].sort((a, b) => a[0].localeCompare(b[0], "zh-Hant")));
});
