import type { GcpUsageSummary } from "@/lib/db";
import { DataState, Disclosure } from "@/components/ui";
import { formatTaipei, formatTokensZh, formatUsd } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";
import { splitTop } from "@/lib/usage-view";

const SHOWN = 5;

/** Vertex 用量（原本在總覽，D4）：整個 GCP 專案的用量，金額是照價目表估算的。 */
export default function VertexUsagePanel({ gcp }: { gcp: GcpUsageSummary }) {
  const { top, rest } = splitTop(gcp.rows, SHOWN);
  return (
    <section className="block tight" id="vertex-usage">
      <div className="panel">
        <div className="usage-head">
          <h2 className="panel-title">Vertex 各模型用量</h2>
          <p>
            整個 Google Cloud 專案的用量，已包含經過閘道的部分，不要再跟閘道的數字相加。
            {gcp.lastFetched ? `更新於 ${formatTaipei(gcp.lastFetched)}。` : ""}
          </p>
        </div>
        {isLoadFailed(gcp) ? (
          <DataState kind="error" what=" Vertex 用量" />
        ) : gcp.rows.length === 0 ? (
          <DataState kind="empty" title="這段期間沒有 Vertex 用量">
            沒有使用 Vertex 的話，這裡是空的很正常。有在用的話，先用上方的日期選單換一段期間看看。
          </DataState>
        ) : (
          <>
            <UsageTable rows={top} label="Vertex 各模型用量" total={gcp} />
            {rest.length > 0 ? (
              <div className="usage-gap">
                <Disclosure title={`其餘 ${rest.length} 個模型`} hint="已算在合計裡">
                  <UsageTable rows={rest} label="Vertex 各模型用量（其餘）" />
                </Disclosure>
              </div>
            ) : null}
            <p className="usage-note">
              花費是用量乘上閘道的單價表算出來的估算值，要付多少以上面的帳單為準。生圖按張數計價，這裡看不到。
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function UsageTable({ rows, label, total }: { rows: GcpUsageSummary["rows"]; label: string; total?: GcpUsageSummary }) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger usage-table">
        <thead>
          <tr>
            <th>模型</th>
            <th className="usage-num">呼叫次數</th>
            <th className="usage-num">輸入</th>
            <th className="usage-num">輸出</th>
            <th className="usage-num">全部 token</th>
            <th className="usage-num">花費（估算）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.model}>
              <td><strong>{r.model}</strong></td>
              <td className="usage-num" data-label="呼叫次數">{r.invocations.toLocaleString("zh-TW")}</td>
              <td className="usage-num" data-label="輸入">{formatTokensZh(r.inputTokens)}</td>
              <td className="usage-num" data-label="輸出">{formatTokensZh(r.outputTokens)}</td>
              <td className="usage-num" data-label="全部 token">{formatTokensZh(r.tokens)}</td>
              <td className="usage-num" data-label="花費（估算）">US${formatUsd(r.estCost)}</td>
            </tr>
          ))}
          {total ? (
            <tr className="row-total">
              <td>合計</td>
              <td className="usage-num" data-label="呼叫次數">{total.totalInvocations.toLocaleString("zh-TW")}</td>
              <td className="usage-num usage-skip" />
              <td className="usage-num usage-skip" />
              <td className="usage-num" data-label="全部 token">{formatTokensZh(total.totalTokens)}</td>
              <td className="usage-num" data-label="花費（估算）">US${formatUsd(total.totalEstCost)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
