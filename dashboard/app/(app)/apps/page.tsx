import {
  listApps,
  getUsageSummary,
  listAppSubscriptions,
  getUnattributedUsage,
  listAppKeyStates,
  listAppLimits,
  getFxRate,
  spendOfKeysSince,
  getKeyModelSettings,
  VERTEX_PASSTHROUGH_PATTERN,
} from "@/lib/db";
import { listGatewayModelNames, DEFAULT_ALIAS } from "@/lib/litellm";
import { resolveRange, taipeiDay } from "@/lib/range";
import { getModelCatalog, notesOf } from "@/lib/model-catalog";
import { sumAppCost, type CostEntry } from "@/lib/apps-cost";
import { last4 } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";
import { gatewayDownNotice, keyGaps } from "@/lib/apps-view";
import { maskSensitive } from "@/lib/failure-reason";
import { gatewayUrl } from "@/lib/public-urls";
import AppsClient from "./AppsClient";
import type { AppView, Gateway } from "./shared";
import "./apps.css";

export const dynamic = "force-dynamic";

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export default async function AppsPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; from?: string; to?: string }>;
}) {
  const range = resolveRange(await searchParams);
  const from = new Date(range.from);
  const to = new Date(range.to);
  const [apps, summary, appSubs, unattributed, limitRows, fx, keyStates] = await Promise.all([
    listApps(),
    getUsageSummary(from, to),
    listAppSubscriptions(),
    getUnattributedUsage(from, to),
    listAppLimits(),
    getFxRate(),
    listAppKeyStates(),
  ]);

  // 每個軟體的模型設定以閘道那把金鑰為準，這裡只是讀出來顯示。
  // 閘道連不上時模型清單是空陣列，對話框會停用儲存（見 lib/apps-models.ts）。
  // 連不上時要另外告訴使用者：下面的狀態是資料庫記的，不是閘道現在的樣子。
  const [keySettings, live, modelNotes] = await Promise.all([
    getKeyModelSettings(apps.map((a) => a.vkey_id ?? "")),
    listGatewayModelNames().then(
      (models): Pick<Gateway, "models" | "down"> => ({ models, down: null }),
      (err: unknown) => ({ models: [], down: gatewayDownNotice(err instanceof Error ? err.message : String(err)) })
    ),
    getModelCatalog()
      .then(notesOf)
      .catch(() => ({}) as Record<string, string>),
  ]);

  // 「本月已用」跟閘道歸零的邊界一致（台北每月 1 日 00:00），不隨頁首選的日期區間變動。
  // 連舊金鑰一起算：月中換過金鑰的軟體，本月花費有一部分記在舊金鑰上。
  const monthStart = new Date(resolveRange({}).from);
  const monthSpend = new Map(
    await Promise.all(
      apps
        .filter((a) => a.status === "active" && a.vkey_id)
        .map(
          async (a) =>
            [a.id, await spendOfKeysSince([a.vkey_id as string, ...(a.retired_vkey_ids ?? [])], monthStart)] as const
        )
    )
  );

  const costByVkey: Record<string, CostEntry> = {};
  for (const row of summary.byApiKey) costByVkey[row.apiKey] = { spend: row.spend, tokens: row.tokens };

  // 讀取失敗要在這裡、對查詢直接回傳的物件檢查，轉成 null 再往下傳。
  const limitsFailed = isLoadFailed(limitRows);
  const statesFailed = isLoadFailed(keyStates);
  const views: (AppView & { active: boolean })[] = apps.map((a) => {
    const limit = limitRows.find((r) => r.appId === a.id);
    const sub = appSubs.find((s) => s.id === a.id);
    const key = a.vkey_id ? keySettings[a.vkey_id] : undefined;
    const state = keyStates.find((s) => s.appId === a.id);
    return {
      id: a.id,
      active: a.status === "active",
      name: a.name,
      description: a.description,
      hasKey: Boolean(a.vkey_id),
      keyTail: last4(a.vkey_id),
      createdAt: new Date(a.created_at).toISOString(),
      spend: summary.available ? sumAppCost(costByVkey, a.vkey_id, a.retired_vkey_ids).spend : null,
      limit: limitsFailed
        ? null
        : {
            hardLimitUsd: limit?.hardLimitUsd ?? null,
            keySpendUsd: limit?.keySpendUsd ?? null,
            keyMaxBudgetUsd: limit?.keyMaxBudgetUsd ?? null,
            budgetResetAt: limit?.budgetResetAt ?? null,
            monthSpendUsd: a.vkey_id ? (monthSpend.get(a.id) ?? null) : 0,
          },
      models: key
        ? {
            // 訂閱、Vertex 直通、預設模型的別名都不是「可勾選的模型」，不要列進去
            allowed: key.models.filter(
              (m) => !m.startsWith("sub-") && m !== VERTEX_PASSTHROUGH_PATTERN && m !== DEFAULT_ALIAS
            ),
            defaultModel: key.aliases?.[DEFAULT_ALIAS] ?? null,
            // 看金鑰原始的清單有沒有東西。上面過濾之後可能是空的，不能拿它判斷「沒有限制」，
            // 否則對話框會預設全勾、一按儲存就開放全部模型。
            restricted: key.models.length > 0,
          }
        : null,
      sub: sub
        ? {
            subs: sub.subs,
            note: sub.sub_note,
            reviewAt: sub.review_at,
            boardName: sub.board_project_name,
            billingIds: sub.billing_client_ids ?? [],
            synced: Boolean(sub.acl_synced_at),
            // 資料庫裡可能存著舊訊息，含閘道位址。先遮再送到瀏覽器。
            syncError: sub.acl_error && maskSensitive(sub.acl_error),
            vertexPassthrough: sub.vertex_passthrough,
          }
        : null,
      gaps: statesFailed ? null : state ? keyGaps(state, state.key) : [],
    };
  });

  return (
    <AppsClient
      apps={views.filter((v) => v.active)}
      archived={views.filter((v) => !v.active)}
      loadFailed={isLoadFailed(apps)}
      spendLabel={range.mode === "custom" ? "所選期間花費" : `${range.label}花費`}
      unowned={
        isLoadFailed(unattributed) || !summary.available
          ? null
          : {
              masterKey: { ...unattributed.masterKey, lastAt: iso(unattributed.masterKey.lastAt) },
              retired: unattributed.retired.map((r) => ({ ...r, alias: r.alias ?? "", lastAt: iso(r.lastAt) })),
              totalCalls: unattributed.totalCalls,
              totalTokens: unattributed.totalTokens,
              totalUsd: unattributed.totalUsd,
            }
      }
      gateway={{ ...live, notes: modelNotes, url: gatewayUrl() }}
      fx={{
        rate: isLoadFailed(fx) ? null : fx.rate,
        note: `1 美元＝${fx.rate.toFixed(2)} 台幣（${fx.day ?? "手動設定"}${
          fx.markupPct ? `，含手續費 ${fx.markupPct}%` : ""
        }${fx.stale ? "，匯率超過兩天沒更新" : ""}）`,
      }}
      today={taipeiDay(new Date())}
    />
  );
}
