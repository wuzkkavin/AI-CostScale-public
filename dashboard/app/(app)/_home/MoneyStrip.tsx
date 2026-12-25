import Link from "next/link";
import type { AllSourceTokens, FxRate, SpendTrend, SubscriptionRow, UsageSummary } from "@/lib/db";
import { formatTokensZh, formatTwd, formatUsd } from "@/lib/format";
import { comparison, freeQuota } from "@/lib/home-view";
import { isLoadFailed } from "@/lib/load-state";
import { sumShown } from "@/lib/money-sum";
import { periodText } from "@/lib/period-text";
import { needsFx } from "@/lib/subs-view";
import type { listQuotaPoolsLive } from "@/lib/keys";
import { monthlyFees } from "@/lib/monthly-fees";

const COMPARE_CLASS = { up: "home-up", down: "home-down", same: "", none: "home-quiet" } as const;

/**
 * 最上面那一列：一大三小。三種性質的金額各自標明，不相加。
 * fx 是 null 代表讀不到匯率，凡是要換算的台幣都不顯示，不拿備用匯率頂替。
 */
export default function MoneyStrip({
  periodLabel,
  summary,
  trend,
  comparable,
  fx,
  subscriptions,
  tokens,
  pools,
}: {
  periodLabel: string;
  summary: UsageSummary;
  trend: SpendTrend;
  /** false 代表整段期間都在未來，沒有上期可以比。 */
  comparable: boolean;
  fx: FxRate | null;
  subscriptions: SubscriptionRow[];
  tokens: AllSourceTokens;
  pools: Awaited<ReturnType<typeof listQuotaPoolsLive>>;
}) {
  return (
    <>
      <div className="ledger-strip home-strip">
        <div className="ledger-cell">
          <h2 className="home-label">
            {periodText(periodLabel)}的 API 花費<span>（實際計費）</span>
          </h2>
          {summary.available ? (
            <Spend summary={summary} trend={trend} comparable={comparable} fx={fx} />
          ) : (
            <Unread />
          )}
        </div>
        <div className="ledger-cell">
          <h2 className="home-label">
            訂閱月費<span>（固定支出）</span>
          </h2>
          <Fees subscriptions={subscriptions} fx={fx} />
        </div>
        <div className="ledger-cell">
          <h2 className="home-label">
            全部 token<span>（用量，不是錢）</span>
          </h2>
          {!summary.available || isLoadFailed(tokens) ? (
            <Unread />
          ) : tokens.all > 0 ? (
            <>
              <div className="stat-figure">
                {formatTokensZh(tokens.all)}
                <span className="unit"> token</span>
              </div>
              <p className="home-note">
                新內容 {formatTokensZh(tokens.fresh)} token，其餘 {tokens.cachedPct.toFixed(1)}%
                是快取重讀。
              </p>
            </>
          ) : (
            <Dash>這段期間沒有用量。</Dash>
          )}
        </div>
        <div className="ledger-cell">
          <h2 className="home-label">
            今天免費額度剩餘<span>（估算）</span>
          </h2>
          <FreeQuota pools={pools} />
        </div>
      </div>
      <p className="home-legend">
        「實際計費」是軟體經過閘道花的錢，「固定支出」每個月都要付，「估算」不是帳單。三種分開看，不要相加。
        <Link href="/manual#money">三種金額差在哪</Link>
      </p>
    </>
  );
}

function Spend({
  summary,
  trend,
  comparable,
  fx,
}: {
  summary: UsageSummary;
  trend: SpendTrend;
  comparable: boolean;
  fx: FxRate | null;
}) {
  const c = comparison({
    comparable,
    deltaPct: trend.deltaPct,
    label: trend.compareLabel,
    previous: fx ? `NT$${formatTwd(trend.previousTwd)}` : null,
  });
  return (
    <>
      <div className="home-hero">
        <div className="hero-figure">
          <span className="unit">US$</span>
          {formatUsd(summary.totalSpend)}
        </div>
        {fx ? <span className="home-twd">約 NT${formatTwd(summary.totalSpend * fx.rate)}</span> : null}
      </div>
      {isLoadFailed(trend) ? (
        <p className="home-compare home-bad">讀不到上期的花費，暫時不能比</p>
      ) : (
        <>
          <p className={`home-compare ${COMPARE_CLASS[c.tone]}`}>{c.text}</p>
          {c.detail ? <p className="home-note">{c.detail}。</p> : null}
          {trend.projectedTwd !== null && fx ? (
            <p className="home-note">
              照目前速度，整期約 <strong>NT${formatTwd(trend.projectedTwd)}</strong>（已過 {trend.daysElapsed}／
              {trend.daysTotal} 天）。
            </p>
          ) : null}
        </>
      )}
      <p className="home-note">
        {fx ? `匯率 ${Number(fx.rate.toFixed(4))}，已含刷卡手續費。` : "讀不到匯率，暫時不換算台幣。"}
      </p>
    </>
  );
}

function Fees({ subscriptions, fx }: { subscriptions: SubscriptionRow[]; fx: FxRate | null }) {
  if (isLoadFailed(subscriptions)) return <Unread />;
  const active = subscriptions.filter((s) => s.status === "active");
  if (active.length === 0) {
    return (
      <Dash>
        還沒有登記訂閱。有付月費的話，到<Link href="/subscriptions">「訂閱」</Link>新增。
      </Dash>
    );
  }
  if (!fx && active.some(needsFx)) return <Unread>讀不到匯率，算不出台幣。請重新整理這一頁。</Unread>;
  const total = sumShown(monthlyFees(active, fx).map((s) => s.monthlyTwd));
  return (
    <>
      <div className="stat-figure">
        <span className="unit">NT$</span>
        {formatTwd(total)}
      </div>
      <p className="home-note">{active.map((s) => s.service).join(" ＋ ")}。照現在的訂閱算，不隨日期改變。</p>
    </>
  );
}

function FreeQuota({ pools }: { pools: Awaited<ReturnType<typeof listQuotaPoolsLive>> }) {
  if (isLoadFailed(pools)) return <Unread />;
  const q = freeQuota(pools);
  const n = (v: number) => v.toLocaleString("zh-TW");
  if (!q.measurable) {
    return (
      <Dash>
        今天用了 {n(q.usedAll)} 次{q.failed > 0 ? `，另有 ${n(q.failed)} 次失敗` : ""}。
        {q.unsetCount === 0 && q.noKeyCount > 0 ? (
          <>
            還沒填免費的金鑰，到<Link href="/keys">「金鑰與模型」</Link>看是哪幾格。
          </>
        ) : (
          <>
            到<Link href="/keys">「金鑰與模型」</Link>填每日上限，才算得出剩多少。
          </>
        )}
      </Dash>
    );
  }
  return (
    <>
      <div className="stat-figure">
        {n(q.remaining)}
        <span className="unit"> 次</span>
      </div>
      <p className="home-note">
        已用 {n(q.used)}／{n(q.limit)} 次{q.failed > 0 ? `，另有 ${n(q.failed)} 次失敗（沒算進去）` : ""}。只算經過閘道的
        {q.unsetCount > 0 ? `，還有 ${q.unsetCount} 組沒填上限` : ""}
        {q.noKeyCount > 0 ? `，還有 ${q.noKeyCount} 組沒填金鑰` : ""}。
      </p>
    </>
  );
}

/** 讀取失敗：不可以顯示 0，也不可以說成沒有資料。 */
function Unread({ children = "資料沒有不見，請重新整理這一頁再試一次。" }: { children?: React.ReactNode }) {
  return (
    <>
      <div className="stat-figure home-bad">讀取失敗</div>
      <p className="home-note">{children}</p>
    </>
  );
}

function Dash({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="stat-figure dash">—</div>
      <p className="home-note">{children}</p>
    </>
  );
}
