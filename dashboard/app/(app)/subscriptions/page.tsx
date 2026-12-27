import { listSubscriptions, listSubscriptionCharges, getFxRate, getSubQuotaUsage } from "@/lib/db";
import { isLoadFailed } from "@/lib/load-state";
import { taipeiDay } from "@/lib/range";
import type { ChargeView } from "@/lib/subs-view";
import { readSettings } from "@/lib/todo-data";
import SubscriptionsClient from "./SubscriptionsClient";
import FxSettingsClient from "./FxSettingsClient";
import SubUsagePanel from "./SubUsagePanel";
import "./subscriptions.css";

export const metadata = { title: "訂閱 · AI CostScale" };
export const dynamic = "force-dynamic";

export default async function SubscriptionsPage() {
  const [subscriptions, charges, fxRate, settings, subQuota] = await Promise.all([
    listSubscriptions(),
    listSubscriptionCharges(),
    getFxRate(),
    readSettings(),
    getSubQuotaUsage(),
  ]);

  // 讀取失敗的標記跨不到瀏覽器端，所以在這裡先判斷，讀不到的一律傳 null。
  return (
    <SubscriptionsClient
      subs={isLoadFailed(subscriptions) ? null : subscriptions}
      // Date 型別跨不到 Client Component，先序列化。
      charges={isLoadFailed(charges) ? null : (JSON.parse(JSON.stringify(charges)) as ChargeView[])}
      fx={
        isLoadFailed(fxRate)
          ? null
          : {
              rate: fxRate.rate,
              base: fxRate.baseRate,
              markupPct: fxRate.markupPct,
              day: fxRate.day,
              stale: fxRate.stale,
            }
      }
      today={taipeiDay(new Date())}
      usage={<SubUsagePanel status={subQuota} now={new Date()} />}
      settings={
        <FxSettingsClient
          initialFx={settings.fx_usd_twd ?? "32.5"}
          initialMarkup={settings.fx_markup_pct ?? "1.5"}
          fxInfo={isLoadFailed(fxRate) || isLoadFailed(settings) ? null : fxRate}
        />
      }
    />
  );
}
