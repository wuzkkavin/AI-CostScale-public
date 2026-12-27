// 訂閱頁「額度使用率」：一定要寫最後收到的時間；太久沒更新時要提醒，而且跟總覽同一句。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installHooks } from "./ts-hooks.mjs";

globalThis.__h = h;
const ui = new URL("../components/ui/index.tsx", import.meta.url).href;
installHooks({
  stubs: {
    "next/link": "export default (p) => globalThis.__h('a', p);",
    "next/navigation": "export const usePathname = () => '/subscriptions'; export const useRouter = () => ({ refresh() {} }); export const useSearchParams = () => new URLSearchParams();",
  },
});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/components/ui") return { url: ui, shortCircuit: true };
    const base = spec.startsWith("./") && ctx.parentURL?.startsWith("file:") ? new URL(spec, ctx.parentURL) : null;
    if (base && fs.existsSync(new URL(base.href + ".tsx"))) return { url: base.href + ".tsx", shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.endsWith(".tsx")) return next(url, ctx);
    const { outputText } = ts.transpileModule(fs.readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
const { default: SubUsagePanel } = await import("../app/(app)/subscriptions/SubUsagePanel.tsx");
const { default: SubscriptionQuota } = await import("../app/(app)/_home/SubscriptionQuota.tsx");

const now = new Date("2026-12-27T04:00:00Z");
const minutesAgo = (m) => new Date(now.getTime() - m * 60_000);
const row = (age, resetInHours, patch = {}) => {
  const resetAt = resetInHours === null ? null : new Date(now.getTime() + resetInHours * 3_600_000);
  return {
    provider: "claude", windowLabel: "Weekly", plan: null, avgPeak: 60, maxPeak: 62, endedCycles: 4, fullCycles: 0,
    currentUsed: resetInHours > 0 ? 41 : null, currentResetAt: resetInHours > 0 ? resetAt : null, resetAt,
    currentPeak: resetInHours > 0 ? 41 : null, currentDropTo: null,
    fetchedAt: minutesAgo(age), ageMinutes: age, stale: age > 60, fiveHourLabel: null, fiveHourFull: null,
    recommendation: "moderate", ...patch,
  };
};
const text = (el) => renderToStaticMarkup(el).replace(/<[^>]+>/g, "");
const panel = (...rows) => text(h(SubUsagePanel, { status: { rows, error: null }, now }));
const WARN = /這是 .+前的資料，請確認訂閱橋接有在執行/;

test("資料是新的：寫最後收到的時間，不提醒", () => {
  const shown = panel(row(6, 96));
  assert.match(shown, /最後收到 12\/27 11:54/);
  assert.doesNotMatch(shown, WARN);
  assert.doesNotMatch(shown, /每 15 分鐘更新一次/);
});

test("還沒過重置時間但資料很舊：說多久沒更新，也說怎麼處理", () => {
  for (const resetIn of [96, null]) {
    const shown = panel(row(1324, resetIn));
    assert.match(shown, /最後收到 12\/26 13:56/);
    assert.match(shown, /這是 22 小時前的資料，請確認訂閱橋接有在執行/);
    assert.match(shown, /有沒有開機/);
    assert.match(shown, /看訂閱橋接通不通/);
  }
});

test("重置時間過了：說還沒有新數字，不叫人去修（跟總覽一樣）", () => {
  const shown = panel(row(7200, -24));
  assert.match(shown, /最後收到 12\/22 12:00，重置之後還沒有新數字/);
  assert.doesNotMatch(shown, WARN);
  assert.doesNotMatch(shown, /有沒有開機/);
});

test("同一筆資料，總覽與訂閱頁要不要提醒、怎麼寫都一致", () => {
  for (const [age, resetIn] of [[6, 96], [60, 96], [61, 96], [1324, 96], [1324, null], [7200, -24]]) {
    const r = row(age, resetIn);
    const home = text(h(SubscriptionQuota, { rows: [{ ...r, usedPercent: 41, remainingPercent: 59, limitReached: false, burnPerDay: null, projectedAtReset: null }], now }));
    assert.equal(panel(r).match(WARN)?.[0], home.match(WARN)?.[0], `${age} ${resetIn}`);
  }
});

test("這週中途歸零過：這週已用是現在的數字，另外寫最高到過多少；沒有就不寫", () => {
  const shown = panel(row(6, 96, { currentUsed: 25, currentPeak: 60, currentDropTo: 0 }));
  assert.match(shown, /這週已用 25%/);
  assert.match(shown, /這週中途歸零過，最高到過 60%。/);
  assert.match(panel(row(6, 96, { currentUsed: 47, currentPeak: 60, currentDropTo: 22 })), /這週已用 47%.*這週中途降下來過，最高到過 60%。/);
  assert.doesNotMatch(panel(row(6, 96)), /這週中途/);
  assert.doesNotMatch(panel(row(7200, -24)), /這週中途/);
});

test("好幾項裡只有一項舊：只在那一項提醒，處理方式寫一次", () => {
  const shown = panel(row(6, 96), row(180, 96, { provider: "codex" }));
  assert.equal(shown.split("請確認訂閱橋接有在執行").length, 2);
  assert.equal(shown.split("每 15 分鐘更新一次").length, 2);
});
