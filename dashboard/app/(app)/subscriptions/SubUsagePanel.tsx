import Link from "next/link";
import type { SubQuotaRecommendation, SubQuotaRow, SubQuotaStatus } from "@/lib/db";
import { DataState, Disclosure } from "@/components/ui";
import { formatTaipei } from "@/lib/format";
import { splitQuota, staleQuotaText } from "@/lib/home-view";

const REC_TEXT: Record<SubQuotaRecommendation, string> = {
  insufficient: "資料還不夠，滿兩週後才有建議",
  "never-used": "這 30 天完全沒用到，可以考慮取消或降級",
  "hit-limit": "曾經用滿，降級會不夠用",
  downgrade: "用不到三成，可以考慮降級",
  moderate: "使用量適中，不用調整",
  "five-hour-only": "只有 5 小時額度，沒有每週額度可以比",
};

/** 需要動作的才上色。 */
const REC_CLASS: Partial<Record<SubQuotaRecommendation, string>> = {
  "never-used": "k-crit",
  "hit-limit": "k-crit",
  downgrade: "k-crit",
};

/** 「Gemini Weekly」「5h」是供應商給的英文名稱，換成看得懂的。 */
function windowText(label: string): string {
  return label.replace(/\bWeekly\b/i, "每週額度").replace(/\b5h\b/i, "5 小時額度");
}

function pct(n: number | null): string {
  return n === null ? "—" : `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
}

/**
 * 額度使用率（過去 30 天）。
 *
 * 以供應商＋視窗名稱為單位，不歸到某一筆訂閱：閘道只抓得到一個 Claude 帳號，
 * 訂閱表與供應商之間也沒有對應關係。
 */
export default function SubUsagePanel({ status, now }: { status: SubQuotaStatus; now: Date }) {
  // 重置時間過了的不提醒，跟總覽一樣：沒在用的訂閱本來就不會再有新數字。
  const { current } = splitQuota(status.rows, now);
  const stale = current.filter((r) => r.stale);
  return (
    <div className="ledger-cell" id="sub-usage">
      <h2 className="subs-label">額度使用率（過去 30 天）</h2>
      {status.error ? (
        <DataState kind="error" what="額度使用率" />
      ) : status.rows.length === 0 ? (
        <DataState kind="empty" title="過去 30 天沒有使用紀錄">
          這裡會顯示訂閱方案的額度用掉幾成，幫你判斷該不該降級。要先在「軟體」頁讓軟體使用訂閱額度，才會有紀錄。
        </DataState>
      ) : (
        <>
          <ul className="subs-use">
            {status.rows.map((r) => (
              <UsageRow key={`${r.provider}|${r.windowLabel}`} r={r} state={!current.includes(r) ? "expired" : r.stale ? "stale" : "fresh"} />
            ))}
          </ul>
          {stale.length > 0 ? (
            <p className="subs-sub">
              數字正常每 15 分鐘更新一次。先看裝訂閱橋接的那台電腦有沒有開機、有沒有登入，再
              <Link href="/usage?view=status">看訂閱橋接通不通</Link>。恢復之後 15 分鐘內會有新數字，那時再決定要不要降級。
              <Link href="/manual#sub-usage">還是沒有更新怎麼辦</Link>
            </p>
          ) : null}
          <Disclosure title="這些數字怎麼看">
            <p>
              「平均」與「最高」看的是每一週用到最高的那個數字。滿兩週才給建議，建議看的也是最高的數字，只供參考。資料保留 30 天。
            </p>
            <p>這裡只看得到一個 Claude 帳號，分不出是下面哪一筆訂閱，請自己對照。</p>
          </Disclosure>
        </>
      )}
    </div>
  );
}

/** 供應商會在一週還沒結束時提前歸零。不說的話，上面的數字比印象中少很多，會以為抓錯。 */
function dropText(r: SubQuotaRow): string {
  if (r.currentDropTo === null) return "";
  return `這週中途${r.currentDropTo < 1 ? "歸零過" : "降下來過"}，最高到過 ${pct(r.currentPeak)}。`;
}

function UsageRow({ r, state }: { r: SubQuotaRow; state: "fresh" | "stale" | "expired" }) {
  const weekly = r.recommendation !== "five-hour-only";
  return (
    <li>
      <div className="subs-use-head">
        <strong>
          {r.provider} · {windowText(r.windowLabel)}
          {r.plan ? `（${r.plan}）` : ""}
        </strong>
        {weekly ? <span className="num">這週已用 {pct(r.currentUsed)}</span> : null}
      </div>
      {weekly ? (
        <div className="rankbar" aria-hidden="true">
          <i className={(r.currentUsed ?? 0) >= 100 ? "bar-over" : "bar-ok"} style={{ width: `${Math.min(r.currentUsed ?? 0, 100)}%` }} />
        </div>
      ) : null}
      <p className={REC_CLASS[r.recommendation]}>{REC_TEXT[r.recommendation]}</p>
      <p className="subs-sub">
        {dropText(r)}
        {weekly
          ? `已結束的 ${r.endedCycles} 週：平均 ${pct(r.avgPeak)}、最高 ${pct(r.maxPeak)}、用滿 ${r.fullCycles} 週。`
          : ""}
        {r.fiveHourFull === null ? "" : `5 小時額度用滿 ${r.fiveHourFull} 次。`}
        {r.currentResetAt ? `${formatTaipei(r.currentResetAt).slice(5)} 重置。` : ""}
        {`最後收到 ${formatTaipei(r.fetchedAt).slice(5)}${state === "expired" ? "，重置之後還沒有新數字" : ""}。`}
      </p>
      {state === "stale" ? <p className="k-crit">{staleQuotaText(r.ageMinutes)}。</p> : null}
    </li>
  );
}
