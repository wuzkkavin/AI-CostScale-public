/**
 * 待處理事項的資料：一次取完，同一次請求內只查一次。
 *
 * 下面的 read* 同一次畫面請求內只算一次（lib/request-cache.ts）。頁面要用同一份資料時
 * 呼叫這裡的版本，就會跟頁首共用結果，不會重複查資料庫。
 */
import { cache } from "react";
import {
  countRecentCalls,
  evaluateBudgets,
  evaluateCreditPools,
  evaluateSpikes,
  getSettings,
  listAppKeyStates,
  listReminders,
} from "@/lib/db";
import { keyGaps } from "@/lib/apps-view";
import { checkState, CHECKED_AT_KEY } from "@/lib/budget-view";
import { monthRange } from "@/lib/format";
import { listConfigDeployments } from "@/lib/keys";
import { isLoadFailed } from "@/lib/load-state";
import { taipeiDay } from "@/lib/range";
import { perRequest } from "@/lib/request-cache";
import { tokenUnset } from "@/lib/secret-check";
import { currentSecurityWarnings } from "@/lib/security-env";
import { buildTodos, type TodoItem } from "@/lib/todo";
import { listExpiringGatewayModels, readUpstreamModels, type ExpiringModel } from "@/lib/upstream-models";

/** getSettings 本身就會共用，留這個名字給已經在用的頁面。 */
export const readSettings = getSettings;
export const readSpikes = perRequest(evaluateSpikes);
export const readCreditPools = perRequest(evaluateCreditPools);
export const readReminders = perRequest(() => listReminders(7));
/** 本月的預算狀況。 */
export const readMonthBudgets = perRequest(() => {
  const range = monthRange(0);
  return evaluateBudgets(new Date(range.from), new Date(range.to));
});

/** 提前幾天提醒模型停用：MODEL_EXPIRY_WARN_DAYS，沒設定是 10 天。 */
export function modelExpiryWarnDays(): number {
  const n = Number(process.env.MODEL_EXPIRY_WARN_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

type ModelsRead = { items: ExpiringModel[]; calls: Record<string, number> | null; failed: boolean };

async function readExpiringModels(): Promise<ModelsRead> {
  const [items, catalog, deployments] = await Promise.all([
    listExpiringGatewayModels(modelExpiryWarnDays()),
    readUpstreamModels(),
    listConfigDeployments(),
  ]);
  // 從來沒抓過供應商清單（檔案不存在）是還沒啟用這項功能，不算讀取失敗。
  const neverFetched = catalog.error !== null && /ENOENT/.test(catalog.error);
  const failed = neverFetched ? false : catalog.error !== null || deployments.length === 0;
  const calls = await countRecentCalls(items.map((i) => i.modelName), 30);
  return { items, calls, failed };
}

/** failed 是讀不到的來源名稱，空陣列代表全部讀到了。 */
export type TodoResult = { items: TodoItem[]; failed: string[] };

export const loadTodos = cache(async (): Promise<TodoResult> => {
  const failed: string[] = [];
  async function read<T>(name: string, run: () => Promise<T>, fallback: T): Promise<T> {
    try {
      const value = await run();
      if (isLoadFailed(value)) failed.push(name);
      return value;
    } catch (err) {
      console.warn(`[todo] ${name} failed:`, err instanceof Error ? err.message : err);
      failed.push(name);
      return fallback;
    }
  }

  const today = taipeiDay(new Date());
  const [budgets, spikes, reminders, credits, models, keys, settings] = await Promise.all([
    read("預算", readMonthBudgets, []),
    read("花費暴增", readSpikes, { day: today, multiplier: 0, minUsd: 0, rows: [], error: null }),
    read("到期日", readReminders, []),
    read("贈金餘額", readCreditPools, []),
    read<ModelsRead>("模型停用日", readExpiringModels, { items: [], calls: null, failed: true }),
    read("金鑰設定", listAppKeyStates, []),
    read<Record<string, string>>("系統設定", readSettings, {}),
  ]);
  if (models.failed && !failed.includes("模型停用日")) failed.push("模型停用日");

  const items = buildTodos({
    period: monthRange(0).from,
    today,
    security: currentSecurityWarnings(),
    budgets,
    spikes,
    reminders,
    credits,
    models: models.items,
    modelCalls: models.calls,
    keyGaps: keys.map((k) => ({ appId: k.appId, name: k.name, gaps: keyGaps(k, k.key) })),
    check: checkState(
      !tokenUnset(process.env.ALERT_CRON_TOKEN),
      settings[CHECKED_AT_KEY],
      failed.includes("系統設定"),
      new Date()
    ),
  });
  return { items, failed };
});
