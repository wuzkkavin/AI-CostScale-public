import { listApps, listAppLimits, listRecentAlerts, getFxRate, getSettings } from "@/lib/db";
import { checkState, CHECKED_AT_KEY, forecast } from "@/lib/budget-view";
import { monthRange } from "@/lib/format";
import { anyLoadFailed, isLoadFailed } from "@/lib/load-state";
import { alertRecipients, mailConfigured } from "@/lib/mail";
import { secretProblem } from "@/lib/secret-check";
import { readMonthBudgets, readSpikes } from "@/lib/todo-data";
import BudgetsClient from "./BudgetsClient";
import HardLimitsPanel from "./HardLimitsPanel";
import SpikePanel from "./SpikePanel";
import AlertsPanel from "./AlertsPanel";
import "./budgets.css";

export const metadata = { title: "預算告警 · AI CostScale" };
export const dynamic = "force-dynamic";

export default async function BudgetsPage() {
  const range = monthRange(0);
  const from = new Date(range.from);
  const to = new Date(range.to);
  const [statuses, apps, limits, alerts, fxRate, spikes, settings] = await Promise.all([
    readMonthBudgets(),
    listApps(),
    listAppLimits(),
    listRecentAlerts(20),
    getFxRate(),
    readSpikes(),
    getSettings(),
  ]);

  // 讀取失敗的標記跨不到瀏覽器端，所以在這裡先判斷。
  // 清單有列但帶著失敗標記，代表預算本身讀得到、花費讀不到。
  const failed = isLoadFailed(statuses);
  const fx = isLoadFailed(fxRate) ? null : fxRate.rate;
  const now = new Date();
  // 判斷方式和設定頁的「定時檢查的通行碼」相同。只把有沒有啟用往下傳，通行碼本身不離開伺服器。
  const autoCheck = secretProblem(process.env.ALERT_CRON_TOKEN) !== "empty";
  const check = checkState(autoCheck, settings[CHECKED_AT_KEY], isLoadFailed(settings), now);
  const mailReady = mailConfigured() && alertRecipients().length > 0;

  return (
    <>
      <BudgetsClient
        budgets={
          failed && statuses.length === 0
            ? null
            : statuses.map((s) => ({ ...s, forecast: forecast(s.spend, s.monthly_limit, from, to, now) }))
        }
        spendUnreadable={failed}
        // 已封存的軟體不再新增預算；它原本就有的預算照樣列在清單裡。
        apps={
          isLoadFailed(apps) ? null : apps.filter((a) => a.status !== "archived").map((a) => ({ id: a.id, name: a.name }))
        }
        autoCheck={autoCheck}
        check={check}
        mailReady={mailReady}
        fx={fx}
      />
      <HardLimitsPanel
        limits={
          anyLoadFailed(apps, limits)
            ? null
            : limits.map((l) => ({ ...l, name: apps.find((a) => a.id === l.appId)?.name ?? `編號 ${l.appId}` }))
        }
        fx={fx}
      />
      {/* 月預算看的是「這個月會不會超」，暴增看的是「今天是不是出事了」，分開放 */}
      <SpikePanel status={isLoadFailed(spikes) || spikes.error ? null : spikes} autoCheck={autoCheck} fx={fx} />
      <AlertsPanel alerts={isLoadFailed(alerts) ? null : alerts} autoCheck={autoCheck} />
    </>
  );
}
