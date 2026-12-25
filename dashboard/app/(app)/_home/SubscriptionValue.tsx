import Link from "next/link";
import type { FxRate, SubscriptionRow, SubscriptionSaving, UnitCostRow, UnitEconomics } from "@/lib/db";
import { DataState, Disclosure } from "@/components/ui";
import { formatTokensZh, formatTwd, formatUsd } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";
import { monthlyFees } from "@/lib/monthly-fees";
import { periodText } from "@/lib/period-text";
import { compareSubscriptions, NO_USAGE_YET, savedOf, timesText } from "@/lib/subs-value";

type View = ReturnType<typeof compareSubscriptions<SubscriptionSaving>>;

const diff = (saved: number) => (saved >= 0 ? `省下 NT$${formatTwd(saved)}` : `多付 NT$${formatTwd(-saved)}`);

/** 訂閱划不划算：先給結論，再給每個訂閱的比較，單價與算法收在下面。 */
export default function SubscriptionValue({
  periodLabel,
  unfinished,
  savings,
  subscriptions,
  unit,
  fx,
}: {
  periodLabel: string;
  /** 期間還沒過完：月費是整個月的，用量還在累積。 */
  unfinished: boolean;
  savings: SubscriptionSaving[];
  subscriptions: SubscriptionRow[];
  unit: UnitEconomics;
  /** null 代表讀不到匯率。 */
  fx: FxRate | null;
}) {
  const savingsOk = fx !== null && !isLoadFailed(savings) && !isLoadFailed(subscriptions);
  const unitOk = fx !== null && !isLoadFailed(unit);
  const v = compareSubscriptions(savings, savingsOk ? monthlyFees(subscriptions, fx) : []);
  return (
    <section className="block tight" id="subscription-value">
      <div className="panel">
        <div className="home-head">
          <h2 className="panel-title">訂閱划不划算</h2>
          <p>把{periodText(periodLabel)}在訂閱裡用掉的 token，換成走 API 要付多少，再和月費比。</p>
        </div>
        {!savingsOk ? (
          <DataState kind="error" what="訂閱的比較" />
        ) : v.verdict === "empty" ? (
          <DataState kind="empty" title="還沒有訂閱可以比" link={{ href: "/subscriptions", label: "到「訂閱」登記月費" }}>
            要有登記過的訂閱，而且電腦有回報 Claude Code 或 Codex 的用量，這裡才算得出來。
          </DataState>
        ) : (
          <>
            {v.verdict === "unknown" ? (
              <>
                <p className="home-verdict">還算不出訂閱划不划算</p>
                {v.unknown.length > 0 ? <Unknown v={v} /> : null}
              </>
            ) : (
              <Compare v={v} unfinished={unfinished} />
            )}
            {v.unknown.some((r) => r.reason === NO_USAGE_YET) ? (
              <p className="home-note">
                目前能接用量的是 Claude 和 ChatGPT。<Link href="/manual#send-usage">怎麼把用量接進來</Link>
              </p>
            ) : null}
            {v.noFee.length > 0 ? (
              <p className="home-note">
                {v.noFee.join("、")} 有用量，但沒有登記月費，不能比。到<Link href="/subscriptions">「訂閱」</Link>登記。
              </p>
            ) : null}
          </>
        )}
        <div className="home-stack">
          <Disclosure title="每百萬 token 多少錢" hint="訂閱和閘道的單價，含快取與扣掉快取兩種">
            {!unitOk ? (
              <DataState kind="error" what="每百萬 token 的成本" />
            ) : unit.rows.length === 0 ? (
              <DataState kind="empty" title="還沒有用量可以算單價" link={{ href: "/usage", label: "到「用量明細」看怎麼接" }}>
                要先讓電腦回報 Claude Code 或 Codex 的用量，才算得出單價。
              </DataState>
            ) : (
              <UnitCosts unit={unit} />
            )}
          </Disclosure>
          <Disclosure title="這些數字怎麼算的" hint="用的價目表與假設">
            <Method models={v.measured} ready={savingsOk} />
          </Disclosure>
        </div>
      </div>
    </section>
  );
}

/** 結論。合計含算不出用量的月費；拿掉它們結論就相反時，兩個數字都寫，不下單一結論。 */
function Verdict({ v, unfinished }: { v: View; unfinished: boolean }) {
  const amount = (n: number) => <strong className={n >= 0 ? "home-down" : "home-up"}>{diff(n)}</strong>;
  const unknown = `這裡面有 ${v.unknown.length} 個訂閱還算不出用量，月費共 NT$${formatTwd(v.unknownFee)} 也算進來了`;
  return (
    <p className="home-verdict">
      {v.verdict === "flip" ? (
        <>
          全部月費算進來是{amount(v.saved)}，只看算得出用量的是{amount(v.savedMeasured)}
          <small>{unknown}，所以還不能說訂閱不划算。</small>
        </>
      ) : (
        <>
          {v.verdict === "save" ? "用訂閱比走 API " : "目前月費比走 API "}
          {amount(v.saved)}
          {v.unknown.length > 0 ? <small>{unknown}，所以算得比較保守。</small> : null}
        </>
      )}
      {unfinished && v.saved < 0 ? <small>這段期間還沒過完，用量會繼續增加，月底再看比較準。</small> : null}
    </p>
  );
}

/** 結論與比較表。算不出用量的也列在表裡，合計才對得上。 */
function Compare({ v, unfinished }: { v: View; unfinished: boolean }) {
  return (
    <>
      <Verdict v={v} unfinished={unfinished} />
      <div className="table-scroll" tabIndex={0} role="region" aria-label="每個訂閱和走 API 的比較">
        <table className="ledger home-table home-cards">
          <thead>
            <tr>
              <th>訂閱</th>
              <th className="home-num">走 API 要付（估算）</th>
              <th className="home-num">月費（固定支出）</th>
              <th className="home-num">相差</th>
            </tr>
          </thead>
          <tbody>
            {v.measured.map((s) => (
              <tr key={s.provider}>
                <td>
                  <strong>{s.provider}</strong>
                  <small>
                    用了 {formatTokensZh(s.tokens)} token
                    {s.fallbackPricedAs
                      ? `，其中 ${formatTokensZh(s.fallbackTokens)} token 沒寫型號，照 ${s.fallbackPricedAs} 的價錢算`
                      : ""}
                  </small>
                </td>
                <td className="home-num" data-label="走 API 要付（估算）">
                  <span>
                    NT${formatTwd(s.apiTwd)}
                    <small>{timesText(s)}</small>
                  </span>
                </td>
                <td className="home-num" data-label="月費（固定支出）">NT${formatTwd(s.feeTwd)}</td>
                <td className="home-num" data-label="相差">{diff(savedOf(s))}</td>
              </tr>
            ))}
            {v.unknown.map((r, i) => (
              <tr key={`unknown-${i}`}>
                <td>
                  <strong>{r.name}</strong>
                  <small>{r.reason}</small>
                </td>
                <td className="home-num" data-label="走 API 要付（估算）">算不出來</td>
                <td className="home-num" data-label="月費（固定支出）">NT${formatTwd(r.feeTwd)}</td>
                <td className="home-num" data-label="相差">—</td>
              </tr>
            ))}
            {v.measured.length + v.unknown.length > 1 ? (
              <tr className="row-total">
                <td>合計</td>
                <td className="home-num" data-label="走 API 要付（估算）">NT${formatTwd(v.api)}</td>
                <td className="home-num" data-label="月費（固定支出）">NT${formatTwd(v.fee)}</td>
                <td className="home-num" data-label="相差">{diff(v.saved)}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** 全部都算不出用量時，只列出是哪幾個、月費多少、為什麼。 */
function Unknown({ v }: { v: View }) {
  return (
    <div className="home-unknown">
      <p>
        有 {v.unknown.length} 個訂閱還算不出來，月費共 <strong>NT${formatTwd(v.unknownFee)}</strong>。
      </p>
      <ul className="home-lines">
        {v.unknown.map((r, i) => (
          <li key={i}>
            <span>
              <strong>{r.name}</strong>
              <small>{r.reason}</small>
            </span>
            <span className="home-figure">NT${formatTwd(r.feeTwd)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const perM = (v: number | null) => (v === null ? "—" : `NT$${formatUsd(v)}`);
const tok = (v: number | null) => (v === null ? "—" : `${formatTokensZh(v)} token`);
/** 說明文字由查詢產生，金額沒有千分位，在這裡補上。 */
const withCommas = (s: string) => s.replace(/NT\$(\d+)/g, (_, n) => `NT$${formatTwd(Number(n))}`);

function UnitCosts({ unit }: { unit: UnitEconomics }) {
  return (
    <>
      <p className="home-note">
        這裡用全部的紀錄算，不跟著上方的日期走。目前有 {unit.windowFrom} 至 {unit.windowTo}（台北時間），共{" "}
        {unit.windowDays.toFixed(1)} 天。
      </p>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="每百萬 token 的成本">
        <table className="ledger home-table home-cards">
          <thead>
            <tr>
              <th>來源</th>
              <th className="home-num">這段成本</th>
              <th className="home-num">全部 token</th>
              <th className="home-num">扣掉快取</th>
              <th className="home-num">快取占比</th>
              <th className="home-num">每百萬，含快取</th>
              <th className="home-num">每百萬，扣掉快取</th>
            </tr>
          </thead>
          <tbody>
            {unit.rows.map((r) => (
              <tr key={r.label}>
                <td>
                  <strong>{r.label}</strong>
                  <small>
                    {r.windowFrom ? `${r.windowFrom} 至 ${r.windowTo}${r.windowDays > 0 ? `，${r.windowDays.toFixed(1)} 天` : ""}` : "沒有紀錄"}
                  </small>
                  {r.note ? <small>{withCommas(r.note)}</small> : null}
                </td>
                <td className="home-num" data-label="這段成本">NT${formatTwd(r.costTwd)}</td>
                <td className="home-num" data-label="全部 token">{tok(r.tokens)}</td>
                <td className="home-num" data-label="扣掉快取">{tok(r.freshTokens)}</td>
                <td className="home-num" data-label="快取占比">{cachedShare(r)}</td>
                <td className="home-num" data-label="每百萬，含快取">{perM(r.twdPerMTok)}</td>
                <td className="home-num" data-label="每百萬，扣掉快取">{perM(r.twdPerMTokFresh)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="home-points">
        <li>快取是同一段內容重複送進模型，不是多做的事。含快取的單價偏樂觀，扣掉快取的偏悲觀，真正的價值在兩者中間。</li>
        <li>每個訂閱開始回報的時間不同，所以各用自己的期間。月費按天數折算，30 天算一個月。</li>
        <li>閘道那一列是牌價，用來對照，不是帳單。直接呼叫供應商的用量不在裡面，看<Link href="/usage/billing">「GCP 帳單」</Link>。</li>
        <li>各列用的模型和做的事不一定相同，單價可以比，做了多少事不能比。</li>
      </ul>
    </>
  );
}

function cachedShare(r: UnitCostRow): string {
  if (!r.tokens || r.cachedTokens === null) return "—";
  const pct = (r.cachedTokens / r.tokens) * 100;
  return pct === 0 ? "0%，沒有快取" : `${pct.toFixed(1)}%`;
}

function Method({ models, ready }: { models: SubscriptionSaving[]; ready: boolean }) {
  return (
    <ul className="home-points">
      {ready && models.length > 0 ? (
        <li>實際用到的型號：{models.map((s) => `${s.provider} ${s.models.join("、") || "（沒寫型號）"}`).join("；")}。</li>
      ) : null}
      <li>
        Claude 照 Anthropic 官方價：Opus 5、4.8 每百萬輸入 US$5、輸出 US$25；Fable 5、5.1 輸入 US$10、輸出
        US$50。快取讀取是 0.1 倍（Fable 5.1 是 0.025 倍），快取寫入 5 分鐘 1.25 倍、1 小時 2 倍。
      </li>
      <li>
        ChatGPT 照 OpenAI 官方價，GPT-5.6 每百萬輸入／輸出：高階 US$4／US$20、中階 US$2／US$12、輕量
        US$0.20／US$1.20。超長內容的官方價是兩倍，這裡一律用一般價，所以偏低估。
      </li>
      <li>價目查詢時間是 2026 年 8 至 9 月，官方調價之後會有落差。</li>
      <li>紀錄裡沒寫型號的用量，用一個固定型號補算，補了多少會寫在那個訂閱的名字下面。</li>
      <li>這是「同樣的 token 走 API 要多少錢」，不是「沒有訂閱就會花這麼多」。沒有訂閱時，用法會比較節省。</li>
    </ul>
  );
}
