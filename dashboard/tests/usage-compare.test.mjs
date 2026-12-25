// 「較上一期」的兩段比較區間。執行：node --test "tests/usage-*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { compareRanges } from "../lib/usage-compare.ts";

/** 台北時間 YYYY-MM-DD[THH:MM] */
const tpe = (s) => new Date(`${s.length === 10 ? `${s}T00:00` : s}:00+08:00`);
const iso = (r) => [r.from.toISOString(), r.to.toISOString()];
const span = (a, b) => [tpe(a).toISOString(), tpe(b).toISOString()];

test("本月過了 22 天（31 天的月）：只比上月同樣長度的那一段", () => {
  const r = compareRanges(tpe("2026-12-01"), tpe("2027-01-01"), tpe("2026-12-22T12:00"));
  assert.deepEqual(iso(r.current), span("2026-12-01", "2026-12-22T12:00"));
  assert.deepEqual(iso(r.previous), span("2026-11-01", "2026-11-22T12:00"));
  assert.equal(r.partial, true);
  assert.equal(r.label, "與上月同期（前 22 天，11/01 至 11/22）相比");
});

test("已結束的上月：整月比整月", () => {
  const r = compareRanges(tpe("2026-11-01"), tpe("2026-12-01"), tpe("2026-12-22T12:00"));
  assert.deepEqual(iso(r.current), span("2026-11-01", "2026-12-01"));
  assert.deepEqual(iso(r.previous), span("2026-10-01", "2026-11-01"));
  assert.equal(r.partial, false);
  assert.equal(r.label, "與前一個月整月（10/01 至 10/31）相比");
});

test("自訂區間結束日在未來：本期算到現在，前期取同樣長度", () => {
  const r = compareRanges(tpe("2026-12-15"), tpe("2026-12-29"), tpe("2026-12-18"));
  assert.deepEqual(iso(r.current), span("2026-12-15", "2026-12-18"));
  assert.deepEqual(iso(r.previous), span("2026-12-01", "2026-12-04"));
  assert.equal(r.label, "與前一段期間的前 3 天（12/01 至 12/03）相比");
});

test("自訂區間已結束：往前推同樣天數", () => {
  const r = compareRanges(tpe("2026-12-08"), tpe("2026-12-15"), tpe("2026-12-22"));
  assert.deepEqual(iso(r.current), span("2026-12-08", "2026-12-15"));
  assert.deepEqual(iso(r.previous), span("2026-12-01", "2026-12-08"));
  assert.equal(r.label, "與前面同樣 7 天（12/01 至 12/07）相比");
});

test("本月 1 日當天：只比上月 1 日到同一時刻", () => {
  const r = compareRanges(tpe("2026-12-01"), tpe("2027-01-01"), tpe("2026-12-01T09:00"));
  assert.deepEqual(iso(r.current), span("2026-12-01", "2026-12-01T09:00"));
  assert.deepEqual(iso(r.previous), span("2026-11-01", "2026-11-01T09:00"));
  assert.equal(r.label, "與上月同期（前 1 天，11/01 至 11/01）相比");
});

test("上月天數比本月已過天數少：比上月整月，不吃到本月", () => {
  const r = compareRanges(tpe("2027-03-01"), tpe("2027-04-01"), tpe("2027-03-30T12:00"));
  assert.deepEqual(iso(r.previous), span("2027-02-01", "2027-03-01"));
  assert.equal(r.label, "與上月整月（02/01 至 02/28）相比");
});

test("區間還沒開始：沒有可比的長度", () => {
  const r = compareRanges(tpe("2027-02-10"), tpe("2027-02-20"), tpe("2026-12-22"));
  assert.equal(r.previous.from.getTime(), r.previous.to.getTime());
  assert.equal(r.label, "這段期間還沒開始，無從比較");
  assert.equal(r.comparable, false);
});

test("已經開始的區間都可比", () => {
  const now = tpe("2026-12-22T12:00");
  assert.equal(compareRanges(tpe("2026-12-01"), tpe("2027-01-01"), now).comparable, true);
  assert.equal(compareRanges(tpe("2026-11-01"), tpe("2026-12-01"), now).comparable, true);
});
