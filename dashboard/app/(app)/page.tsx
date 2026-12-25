import {
  combineAllSourceTokens,
  getCliGatewayOverlap,
  getCliUsageSummary,
  getFxRate,
  getSpendTrend,
  getSubscriptionCalls,
  getSubscriptionSavings,
  getUnitEconomics,
  getUsageSummary,
  listApps,
  listSubscriptions,
  listSubUsage,
} from "@/lib/db";
import OnboardingSection from "@/components/OnboardingSection";
import { Notice, PageHead } from "@/components/ui";
import { listQuotaPoolsLive } from "@/lib/keys";
import { isLoadFailed } from "@/lib/load-state";
import { subscriptionUse } from "@/lib/home-view";
import { resolveRange } from "@/lib/range";
import { readSpikes } from "@/lib/todo-data";
import { compareRanges } from "@/lib/usage-compare";
import MoneyStrip from "./_home/MoneyStrip";
import SpendTrendPanel from "./_home/SpendTrendPanel";
import { AppRanking, ModelMix, SubscriptionUse, TokenSources } from "./_home/SpendingPanels";
import SubscriptionQuota from "./_home/SubscriptionQuota";
import SubscriptionValue from "./_home/SubscriptionValue";
import "./_home/home.css";

export const dynamic = "force-dynamic";

/** 總覽：這段期間花了多少、花在哪、有沒有異常。 */
export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; from?: string; to?: string; onboarding?: string }>;
}) {
  const params = await searchParams;
  const range = resolveRange(params);
  const from = new Date(range.from);
  const to = new Date(range.to);
  // 匯出的期間要跟畫面上看到的一致。
  const exportQs = range.mode === "custom" ? `from=${range.fromDay}&to=${range.toDay}` : `range=${range.mode}`;

  // 匯率要先拿到，後面幾支查詢要用它換算台幣。
  const fxRate = await getFxRate();
  const { comparable, partial } = compareRanges(from, to, new Date());
  const includesToday = comparable && partial;
  const [summary, apps, subscriptions, pools, subUsage, trend, unit, cli, savings, spikes, subCalls, overlap] = await Promise.all([
    getUsageSummary(from, to),
    listApps(),
    listSubscriptions(),
    listQuotaPoolsLive(),
    listSubUsage(),
    getSpendTrend(from, to, fxRate.rate),
    getUnitEconomics(fxRate.rate),
    getCliUsageSummary(from, to),
    getSubscriptionSavings(from, to, fxRate.rate),
    includesToday ? readSpikes() : null,
    getSubscriptionCalls(from, to),
    getCliGatewayOverlap(from, to),
  ]);
  const fx = isLoadFailed(fxRate) ? null : fxRate;
  const tokens = combineAllSourceTokens(summary.totalTokens, cli, overlap);
  // 軟體清單讀不到時，每一筆都會對不到名字，所以跟查不到用量一樣當成讀不到。
  const subUse = isLoadFailed(subCalls) || isLoadFailed(apps) ? null : subscriptionUse(apps, subCalls);

  return (
    <>
      <OnboardingSection force={params.onboarding === "1"} />
      <PageHead title="總覽" desc="這段期間花了多少、花在哪裡、有沒有異常。" help="overview" />
      <section className="block">
        {range.invalid ? (
          <Notice tone="warn" className="home-invalid">
            {range.invalid}。
          </Notice>
        ) : null}
        <MoneyStrip
          periodLabel={range.label}
          summary={summary}
          trend={trend}
          comparable={comparable}
          fx={fx}
          subscriptions={subscriptions}
          tokens={tokens}
          pools={pools}
        />
      </section>
      <section className="block tight">
        <SpendTrendPanel periodLabel={range.label} available={summary.available} daily={summary.daily} spikes={spikes} />
      </section>
      <section className="block tight">
        <div className="cols">
          <div className="home-col">
            <AppRanking summary={summary} apps={apps} subUse={subUse ?? []} exportQs={exportQs} />
            <SubscriptionUse rows={subUse} />
          </div>
          <div className="home-col">
            <ModelMix summary={summary} hasSubUse={subUse?.length !== 0} />
            <TokenSources tokens={tokens} available={summary.available} />
          </div>
        </div>
      </section>
      <SubscriptionValue
        periodLabel={range.label}
        unfinished={includesToday}
        savings={savings}
        subscriptions={subscriptions}
        unit={unit}
        fx={fx}
      />
      <SubscriptionQuota rows={subUsage} now={new Date()} />
    </>
  );
}
