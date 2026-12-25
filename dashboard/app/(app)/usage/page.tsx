import Link from "next/link";
import { Notice } from "@/components/ui";
import { resolveRange } from "@/lib/range";
import { parseUsageView, usageViewHref, type UsageView } from "@/lib/usage-view";
import HashTarget from "./HashTarget";
import HashView from "./HashView";
import RoutingSection from "./RoutingSection";
import SavingSection from "./SavingSection";
import TelemetrySection from "./TelemetrySection";
import "./usage.css";

export const metadata = { title: "通道與用量 · AI CostScale" };
export const dynamic = "force-dynamic";

const VIEWS: { view: UsageView; label: string }[] = [
  { view: "usage", label: "用量" },
  { view: "status", label: "通道狀態" },
  { view: "saving", label: "省錢建議" },
];

/** 三段各自查自己要的資料：只有目前這一段的元件會被執行。 */
export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; range?: string; from?: string; to?: string }>;
}) {
  const params = await searchParams;
  const view = parseUsageView(params.view);
  const range = resolveRange(params);
  const scope: Record<UsageView, string> = {
    usage: `期間：${range.fromDay} 至 ${range.toDay}`,
    status: "現在的狀態，不受上方日期影響",
    saving: "固定看過去 30 天，不受上方日期影響",
  };

  return (
    <>
      <HashView view={view} range={{ range: params.range, from: params.from, to: params.to }} />
      <HashTarget key={view} />
      <div className="usage-viewbar">
        <nav className="usage-seg" aria-label="通道與用量的分段">
          {VIEWS.map((v) => (
            <Link
              key={v.view}
              href={usageViewHref(v.view, params)}
              scroll={false}
              aria-current={v.view === view ? "page" : undefined}
            >
              {v.label}
            </Link>
          ))}
        </nav>
        <span className="usage-scope">{scope[view]}</span>
      </div>
      {range.invalid && view === "usage" ? (
        <Notice tone="warn" className="usage-gap">{range.invalid}。</Notice>
      ) : null}

      {view === "usage" ? <TelemetrySection from={range.from} to={range.to} /> : null}
      {view === "status" ? <RoutingSection /> : null}
      {view === "saving" ? <SavingSection /> : null}
    </>
  );
}
