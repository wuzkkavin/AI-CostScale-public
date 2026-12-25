import Link from "next/link";
import type { SpikeStatus } from "@/lib/db";
import { DataState, Disclosure } from "@/components/ui";
import { fillDays } from "@/lib/channels-chart";
import { formatUsd } from "@/lib/format";
import { chartTicks, shortDay, tickText } from "@/lib/home-view";
import { isLoadFailed } from "@/lib/load-state";

type Day = { date: string; spend: number };

/** 每天花多少。文字全部是網頁文字，不放在圖裡，手機上才不會跟著圖縮小。 */
export default function SpendTrendPanel({
  periodLabel,
  available,
  daily: raw,
  spikes,
}: {
  periodLabel: string;
  available: boolean;
  daily: Day[];
  /** 只有看的期間包含今天才傳；null 就不提今天有沒有暴增。 */
  spikes: SpikeStatus | null;
}) {
  const daily = fillDays(raw);
  const peak = daily.reduce<Day | null>((best, d) => (!best || d.spend > best.spend ? d : best), null);
  return (
    <div className="panel">
      <div className="home-head">
        <h2 className="panel-title">每天花多少</h2>
        <p>
          {periodLabel}，經過閘道的實際計費。
          {available && peak && peak.spend > 0 ? (
            <>
              最高的一天是 {shortDay(peak.date)}，<strong>US${formatUsd(peak.spend)}</strong>。
            </>
          ) : null}
          {spikes ? <Spikes status={spikes} /> : null}
        </p>
      </div>
      {!available ? (
        <DataState kind="error" what="每天的花費" />
      ) : peak === null ? (
        <DataState kind="empty" title="這段期間沒有花費" link={{ href: "/apps", label: "到「軟體」新增或查看軟體" }}>
          軟體用發給它的金鑰呼叫過一次，這裡就會出現走勢圖。也可以用上方的日期換一段期間。
        </DataState>
      ) : (
        <>
          <Chart daily={daily} peak={peak} />
          <div className="home-gap">
            <Disclosure title="看每一天的數字" hint={`${daily.length} 天`}>
              <div className="table-scroll" tabIndex={0} role="region" aria-label="每天的花費">
                <table className="ledger home-table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th className="home-num">花費（實際計費）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...daily].reverse().map((d) => (
                      <tr key={d.date}>
                        <td>{d.date}</td>
                        <td className="home-num">US${formatUsd(d.spend)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Disclosure>
          </div>
        </>
      )}
    </div>
  );
}

function Spikes({ status }: { status: SpikeStatus }) {
  if (isLoadFailed(status)) return <span className="home-bad">讀不到今天有沒有花費暴增。</span>;
  const hits = status.rows.filter((r) => r.spiking);
  if (hits.length === 0) return <>今天沒有軟體花費暴增。</>;
  return (
    <span className="home-up">
      今天花費暴增：{hits.map((r) => r.name).join("、")}，<Link href="/budgets#spike">看細節</Link>。
    </span>
  );
}

const W = 1000;
const H = 200;

function Chart({ daily, peak }: { daily: Day[]; peak: Day }) {
  const ticks = chartTicks(peak.spend);
  const top = ticks[ticks.length - 1];
  const n = daily.length;
  const x = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => (1 - v / top) * 100;
  const line = daily.map((d, i) => `${(x(i) * W) / 100},${((y(d.spend) * H) / 100).toFixed(1)}`).join(" ");
  const labels = n === 1 ? [0] : n === 2 ? [0, 1] : [0, Math.floor((n - 1) / 2), n - 1];
  const step = 100 / Math.max(n - 1, 1);
  return (
    <figure className="home-chart">
      <div className="home-chart-y" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ top: `${y(t)}%` }}>
            US${tickText(t, ticks)}
          </span>
        ))}
      </div>
      <div className="home-chart-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`每天花費折線圖，${daily[0].date} 到 ${daily[n - 1].date}，最高是 ${peak.date} 的 US$${formatUsd(peak.spend)}。每一天的數字在下方的表格。`}
        >
          <defs>
            <linearGradient id="home-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <line key={t} className={t === 0 ? "home-axis" : "home-grid"} x1={0} x2={W} y1={(y(t) * H) / 100} y2={(y(t) * H) / 100} />
          ))}
          {n > 1 ? (
            <>
              <polygon fill="url(#home-fill)" points={`0,${H} ${line} ${W},${H}`} />
              <polyline className="home-line" points={line} />
            </>
          ) : null}
          {daily.map((d, i) => (
            <rect key={d.date} className="home-hit" x={((x(i) - step / 2) * W) / 100} y={0} width={(step * W) / 100} height={H}>
              <title>{`${d.date}　US$${formatUsd(d.spend)}`}</title>
            </rect>
          ))}
        </svg>
        <i className="home-dot" style={{ left: `${x(daily.indexOf(peak))}%`, top: `${y(peak.spend)}%` }} aria-hidden="true" />
      </div>
      <div className="home-chart-x" aria-hidden="true">
        {labels.map((i, k) => (
          <span key={i} data-at={n === 1 ? "mid" : k === 0 ? "start" : k === labels.length - 1 ? "end" : "mid"} style={{ left: `${x(i)}%` }}>
            {shortDay(daily[i].date)}
          </span>
        ))}
      </div>
    </figure>
  );
}
