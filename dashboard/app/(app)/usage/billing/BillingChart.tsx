import { fillDays } from "@/lib/channels-chart";
import { formatTwd } from "@/lib/format";
import { chartTicks, shortDay, tickText } from "@/lib/home-view";

const W = 1000;
const H = 200;

/** 每天的費用。金額刻度與日期是網頁文字，放在圖的外面，不會壓到線，也不會跟著圖縮小。 */
export default function BillingChart({ daily: raw }: { daily: { date: string; spend: number }[] }) {
  const daily = fillDays(raw);
  const n = daily.length;
  const peak = daily.reduce((best, d) => (d.spend > best.spend ? d : best), daily[0]);
  const ticks = chartTicks(peak.spend);
  const top = ticks[ticks.length - 1];
  const x = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  // 退款那天會是負數，圖上停在 0，數字看滑鼠提示
  const y = (v: number) => (1 - Math.max(v, 0) / top) * 100;
  const line = daily.map((d, i) => `${(x(i) * W) / 100},${((y(d.spend) * H) / 100).toFixed(1)}`).join(" ");
  const labels = n === 1 ? [0] : n === 2 ? [0, 1] : [0, Math.floor((n - 1) / 2), n - 1];
  const step = 100 / Math.max(n - 1, 1);
  return (
    <figure className="usage-chart">
      <div className="usage-chart-y" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ top: `${y(t)}%` }}>NT${tickText(t, ticks)}</span>
        ))}
      </div>
      <div className="usage-chart-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`每天費用折線圖，${daily[0].date} 到 ${daily[n - 1].date}，最高是 ${peak.date} 的 NT$${formatTwd(peak.spend)}`}
        >
          {ticks.map((t) => (
            <line key={t} className={t === 0 ? "usage-axis" : undefined} x1={0} x2={W} y1={(y(t) * H) / 100} y2={(y(t) * H) / 100} />
          ))}
          {n > 1 ? (
            <>
              <polygon points={`0,${H} ${line} ${W},${H}`} />
              <polyline points={line} />
            </>
          ) : null}
          {daily.map((d, i) => (
            <rect key={d.date} x={((x(i) - step / 2) * W) / 100} y={0} width={(step * W) / 100} height={H}>
              <title>{`${d.date}　NT$${formatTwd(d.spend)}`}</title>
            </rect>
          ))}
        </svg>
        <i style={{ left: `${x(daily.indexOf(peak))}%`, top: `${y(peak.spend)}%` }} aria-hidden="true" />
      </div>
      <div className="usage-chart-x" aria-hidden="true">
        {labels.map((i, k) => (
          <span key={i} data-at={n === 1 ? "mid" : k === 0 ? "start" : k === labels.length - 1 ? "end" : "mid"} style={{ left: `${x(i)}%` }}>
            {shortDay(daily[i].date)}
          </span>
        ))}
      </div>
    </figure>
  );
}
