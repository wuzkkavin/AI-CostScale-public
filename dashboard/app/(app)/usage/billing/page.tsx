import Link from "next/link";
import { getBillingSummary, getGcpUsage, getVertexReconciliation, listCreditSources } from "@/lib/db";
import { DataState, Disclosure, Notice } from "@/components/ui";
import { formatTaipei, formatTokensZh, formatTwd } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";
import { resolveRange } from "@/lib/range";
import { readCreditPools } from "@/lib/todo-data";
import { splitTop } from "@/lib/usage-view";
import HashTarget from "../HashTarget";
import BillingChart from "./BillingChart";
import CreditPoolPanel from "./CreditPoolPanel";
import VertexRecon from "./VertexRecon";
import VertexUsagePanel from "./VertexUsagePanel";
import "../usage.css";

export const metadata = { title: "GCP 帳單 · AI CostScale" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = {
  vertex: "Vertex",
  aistudio: "AI Studio",
  apple: "Vertex（第二帳號）",
};
const sourceName = (s: string) => SOURCE_LABEL[s] ?? s;

const SHOWN_CLIENTS = 6;

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; from?: string; to?: string }>;
}) {
  const params = await searchParams;
  const range = resolveRange(params);
  const from = new Date(range.from);
  const to = new Date(range.to);
  const [billing, vertex, gcp, credits, sources] = await Promise.all([
    getBillingSummary(from, to),
    getVertexReconciliation(from, to),
    getGcpUsage(from, to),
    readCreditPools(),
    listCreditSources(),
  ]);

  // 落後超過兩天就提醒：帳單本來就晚一到兩天，再久就分不出是還在補還是斷了。
  const laggy = billing.states.filter((s) => s.lagDays !== null && s.lagDays > 2);
  const mixedCurrency = billing.currencies.filter((c) => c !== "TWD");
  const hasRows = billing.byClient.length > 0;
  const clients = splitTop(billing.byClient, SHOWN_CLIENTS);

  return (
    <>
      <HashTarget />
      <section className="block tight">
        {range.invalid ? <Notice tone="warn" className="usage-below">{range.invalid}。</Notice> : null}
        {mixedCurrency.length > 0 ? (
          <Notice tone="error" className="usage-below" title="合計不能用">
            帳單裡有台幣以外的幣別（{mixedCurrency.join("、")}），下面的合計把不同幣別直接相加了。
          </Notice>
        ) : null}
        {laggy.length > 0 ? (
          <Notice tone="warn" className="usage-below" title="最近幾天的費用還沒進來">
            {laggy.map((s) => `${sourceName(s.source)} 只到 ${s.maxUsageDay}（晚了 ${s.lagDays} 天）`).join("；")}
            。下面的合計會偏低，先不要拿來跟信用卡帳單對，Google 補齊之後就會正確。
          </Notice>
        ) : null}

        {!billing.available ? (
          <DataState kind="error" what=" GCP 帳單" />
        ) : billing.states.length === 0 && !hasRows ? (
          <DataState kind="setup" title="還沒有接上 Google 帳單" link={{ href: "/manual#connect-billing", label: "看說明頁怎麼接" }}>
            接上之後，這裡會顯示 Google 實際算的金額。沒有用 Google Cloud 的話，可以不用理會這一頁。
          </DataState>
        ) : (
          <div className="ledger-strip usage-strip">
            <div className="ledger-cell">
              <h2 className="usage-figlabel">原價合計<span>（實際計費）</span></h2>
              <div className="stat-figure">
                <span className="unit">NT$</span>
                {formatTwd(billing.totalGross)}
              </div>
              <div className="ledger-note">Google 算的金額，還沒扣贈金與折扣</div>
            </div>
            <div className="ledger-cell">
              <h2 className="usage-figlabel">贈金與折扣抵掉</h2>
              <div className="stat-figure">
                <span className="unit">NT$</span>
                {formatTwd(billing.totalCredit)}
              </div>
              <div className="ledger-note">負數代表少付的錢</div>
            </div>
            <div className="ledger-cell">
              <h2 className="usage-figlabel">實際要付<span>（實際計費）</span></h2>
              <div className="stat-figure">
                <span className="unit">NT$</span>
                {formatTwd(billing.totalNet)}
              </div>
              <div className="ledger-note">顯示 0 是贈金抵掉，不是沒用量</div>
            </div>
            <div className="ledger-cell">
              <h2 className="usage-figlabel">帳單資料到</h2>
              {billing.states.length > 0 ? (
                <>
                  <div className="stat-figure">{billing.states.map((s) => s.maxUsageDay ?? "—").sort()[0]}</div>
                  <div className="ledger-note">
                    {billing.states.map((s) => `${sourceName(s.source)} ${s.maxUsageDay ?? "—"}`).join("　")}
                  </div>
                </>
              ) : (
                <>
                  <div className="stat-figure dash">—</div>
                  <div className="ledger-note">還沒有抓過帳單</div>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 贈金餘額不跟著日期選單走：它算的是「從核對那天到現在」。 */}
      <CreditPoolPanel
        pools={JSON.parse(JSON.stringify(credits))}
        sources={isLoadFailed(sources) ? null : sources.map((s) => ({ ...s, name: sourceName(s.source) }))}
        failed={isLoadFailed(credits)}
      />

      {billing.available && !hasRows && billing.states.length > 0 ? (
        <section className="block tight">
          <div className="panel">
            <DataState kind="empty" title={`${range.label}沒有帳單資料`}>
              Google 的帳單會晚一到兩天。可以用上方的日期選單看別的期間。
            </DataState>
          </div>
        </section>
      ) : null}

      {hasRows ? (
        <>
          <section className="block tight">
            <div className="cols usage-cols">
              <div className="usage-col">
                <div className="panel usage-trend">
                  <div className="usage-head">
                    <h2 className="panel-title">每天的費用</h2>
                    <p>原價，實際計費。最後幾天偏低是帳單還沒補齊。</p>
                  </div>
                  <BillingChart daily={billing.daily.map((d) => ({ date: d.date, spend: d.gross }))} />
                </div>
                <div className="panel">
                  <div className="usage-head">
                    <h2 className="panel-title">依軟體</h2>
                    <p>AI Studio 的帳單只分得出專案，所以那幾列顯示的是專案代號。</p>
                  </div>
                  <ClientTable rows={clients.top} label="依軟體的費用" />
                  {clients.rest.length > 0 ? (
                    <div className="usage-gap">
                      <Disclosure title={`其餘 ${clients.rest.length} 列`} hint="依原價由高到低">
                        <ClientTable rows={clients.rest} label="依軟體的費用（其餘）" />
                      </Disclosure>
                    </div>
                  ) : null}
                  <p className="usage-note">
                    「(未標示)」是認不出哪個軟體的費用，經過閘道的都在這裡。要分出直接呼叫 Google 的軟體，到
                    <Link href="/apps">「軟體」</Link>填帳單標籤。
                  </p>
                </div>
              </div>
              <div className="panel">
                <div className="usage-head">
                  <h2 className="panel-title">依計價項目</h2>
                  <p>金額最高的前 12 項。用量是 Google 記的，文字模型就是 token 數。</p>
                </div>
                <div className="table-scroll" tabIndex={0} role="region" aria-label="依計價項目的費用">
                  <table className="ledger usage-table">
                    <thead>
                      <tr>
                        <th>項目</th>
                        <th className="usage-num">用量</th>
                        <th className="usage-num">原價</th>
                        <th className="usage-num">實際要付</th>
                      </tr>
                    </thead>
                    <tbody>
                      {billing.bySku.map((s) => (
                        <tr key={`${s.service}-${s.sku}`}>
                          <td>
                            {s.sku} <span className="usage-muted">{s.service}</span>
                          </td>
                          <td className="usage-num" data-label="用量">{s.usageAmount > 0 ? formatTokensZh(s.usageAmount) : "—"}</td>
                          <td className="usage-num" data-label="原價">NT${formatTwd(s.gross)}</td>
                          <td className="usage-num" data-label="實際要付">NT${formatTwd(s.net)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="usage-note">
                  免費額度不會出現在帳單上，免費金鑰用了多少看<Link href="/keys">「金鑰與模型」</Link>。
                </p>
              </div>
            </div>
          </section>
        </>
      ) : null}

      <VertexUsagePanel gcp={gcp} />

      <section className="block tight usage-stack">
        <VertexRecon vertex={vertex} />
        {billing.available && billing.states.length > 0 ? (
          <Disclosure id="export-state" title="帳單有沒有持續更新" hint="總額看起來怪怪的時候再看">
            <div className="table-scroll" tabIndex={0} role="region" aria-label="帳單更新狀態">
              <table className="ledger usage-table">
                <thead>
                  <tr>
                    <th>來源</th>
                    <th className="usage-num">已收到的資料</th>
                    <th className="usage-num">Google 最後一次更新</th>
                  </tr>
                </thead>
                <tbody>
                  {billing.states.map((s) => (
                    <tr key={s.source}>
                      <td><strong>{sourceName(s.source)}</strong></td>
                      <td className="usage-num" data-label="已收到的資料">{s.rowsSeen.toLocaleString("zh-TW")} 列</td>
                      <td className="usage-num" data-label="Google 最後一次更新">
                        {s.maxExportTime ? formatTaipei(s.maxExportTime) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="usage-note">最後一次更新的時間好幾天沒有前進，代表帳單斷了，不是沒有花費。</p>
          </Disclosure>
        ) : null}
      </section>
    </>
  );
}

type ClientRow = Awaited<ReturnType<typeof getBillingSummary>>["byClient"][number];

function ClientTable({ rows, label }: { rows: ClientRow[]; label: string }) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger usage-table">
        <thead>
          <tr>
            <th>軟體</th>
            <th>來源</th>
            <th className="usage-num">原價</th>
            <th className="usage-num">實際要付</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={`${c.source}-${c.clientId}`}>
              <td><strong>{c.clientId}</strong></td>
              <td data-label="來源">{sourceName(c.source)}</td>
              <td className="usage-num" data-label="原價">NT${formatTwd(c.gross)}</td>
              <td className="usage-num" data-label="實際要付">NT${formatTwd(c.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
