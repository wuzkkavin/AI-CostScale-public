import Link from "next/link";
import type { BudgetAlertRow } from "@/lib/db";
import { DataState } from "@/components/ui";
import { formatTaipei, formatUsd } from "@/lib/format";
import { budgetName, LEVEL_CLASS, LEVEL_TEXT } from "@/lib/budget-view";

/** 預算提醒的紀錄，最近 20 筆。alerts 是 null 代表讀不到。 */
export default function AlertsPanel({
  alerts,
  autoCheck,
}: {
  alerts: BudgetAlertRow[] | null;
  /** 主機的定時檢查有沒有啟用。沒啟用就不會寄信，也不會有新的紀錄。 */
  autoCheck: boolean;
}) {
  return (
    <section className="block tight" id="alerts">
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">通知紀錄</h2>
          <span className="bud-sub">最近 20 筆預算提醒。同一筆預算，每種狀態一個月只通知一次。</span>
        </div>
        {!alerts ? (
          <DataState kind="error" what="通知紀錄" />
        ) : alerts.length === 0 ? (
          <DataState kind="empty" title="還沒有發過通知">
            {autoCheck ? (
              "花費到了上面任何一筆預算的門檻，就會記在這裡。每小時檢查一次。"
            ) : (
              <>
                還沒啟用自動檢查，超過預算不會寄信，也不會記在這裡。要設定什麼，看<Link href="/settings">「設定」</Link>的「定時檢查的通行碼」。
              </>
            )}
          </DataState>
        ) : (
          <ul className="bud-list">
            {alerts.map((a) => (
              <li key={a.id} className="bud-row">
                <div className="bud-main">
                  <h3 className="bud-name">
                    {budgetName(a)} <span className={LEVEL_CLASS[a.level]}>{LEVEL_TEXT[a.level]}</span>
                  </h3>
                  <p>
                    {formatTaipei(a.fired_at)}，{a.period} 的預算
                  </p>
                </div>
                <div className="bud-money">
                  <p className="bud-amt num">
                    US${formatUsd(Number(a.spend_usd))} ／ US${formatUsd(Number(a.limit_usd))}
                  </p>
                  <p>
                    用了 {Number(a.pct).toFixed(1)}%，{a.email_error ? "寄信失敗" : a.emailed_at ? "已寄信" : "沒有寄信"}
                  </p>
                </div>
                {a.email_error ? <p className="bud-wide k-over">寄信失敗的原因：{a.email_error}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
