import type { VertexReconciliation } from "@/lib/db";
import { DataState, Disclosure } from "@/components/ui";
import { formatTokensZh, formatUsd } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";

/** 對帳要逐位核對，保留兩位小數；取整數會看不出細小的差額。 */
function twd2(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 核對：Google 帳單、閘道自己記的金額、Google 記的 token 三邊對不對得起來。 */
export default function VertexRecon({ vertex }: { vertex: VertexReconciliation }) {
  const directTotal = vertex.direct.reduce((s, d) => s + d.gross, 0);
  const days = vertex.fxWindowFrom ? `${vertex.fxWindowFrom} 至 ${vertex.fxWindowTo}` : null;
  return (
    <Disclosure id="vertex-recon" title="核對閘道與 Google 帳單" hint="多少經過閘道、多少是軟體直接呼叫 Vertex">
      {isLoadFailed(vertex) ? (
        <DataState kind="error" what="核對資料" />
      ) : vertex.empty ? (
        <DataState kind="empty" title="這段期間沒有 Vertex 帳單可以核對">
          Google 的帳單會晚一到兩天，也可以用上方的日期選單換一段期間。
        </DataState>
      ) : (
        <>
          <p className="usage-scope">
            核對期間 {vertex.windowFrom} 至 {vertex.windowTo}，只算到帳單補齊的那一天。金額是 Google 帳單的原價（實際計費）。
          </p>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="核對閘道與 Google 帳單">
            <table className="ledger usage-table">
              <thead>
                <tr>
                  <th>費用來源</th>
                  <th className="usage-num">原價</th>
                  <th className="usage-num">token</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <strong>經過閘道</strong>
                    <small>帳單上沒有軟體標籤的部分</small>
                  </td>
                  <td className="usage-num" data-label="原價">NT${twd2(vertex.billUnlabeled)}</td>
                  <td className="usage-num" data-label="token">{formatTokensZh(vertex.gatewayTokens)}</td>
                </tr>
                {vertex.direct.map((d) => (
                  <tr key={d.clientId}>
                    <td>
                      <strong>{d.clientId}</strong>
                      <small>直接呼叫，沒有經過閘道</small>
                    </td>
                    <td className="usage-num" data-label="原價">NT${twd2(d.gross)}</td>
                    <td className="usage-num" data-label="token">—</td>
                  </tr>
                ))}
                <tr className="row-total">
                  <td>
                    Vertex 合計
                    <small>
                      抵掉 NT${twd2(vertex.billCredit)}，實際要付 NT${twd2(vertex.billNet)}
                    </small>
                  </td>
                  <td className="usage-num" data-label="原價">NT${twd2(vertex.billGross)}</td>
                  <td className="usage-num" data-label="token">{formatTokensZh(vertex.vertexTokens)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="核對結果">
            <table className="ledger usage-table">
              <thead>
                <tr>
                  <th>核對結果</th>
                  <th className="usage-num">數字</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <strong>閘道自己記的金額</strong>
                    <small>同一段期間，只算 Vertex</small>
                  </td>
                  <td className="usage-num" data-label="數字">US${formatUsd(vertex.gatewayUsd, 4)}</td>
                </tr>
                <tr>
                  <td>
                    <strong>推算出來的匯率</strong>
                    <small>
                      帳單金額除以閘道金額，{days ? `只算 ${days}` : "這段期間沒有兩邊都有資料的日子"}。接近銀行匯率就代表兩邊對得上
                    </small>
                  </td>
                  <td className="usage-num" data-label="數字">
                    {vertex.impliedFx !== null ? vertex.impliedFx.toFixed(3) : "—"}
                  </td>
                </tr>
                <tr>
                  <td>
                    <strong>經過閘道的比例</strong>
                    <small>
                      {vertex.gatewayTokenShare !== null
                        ? `${formatTokensZh(vertex.fxWindowGatewayTokens)} ÷ ${formatTokensZh(vertex.fxWindowVertexTokens)} token，其餘是直接呼叫`
                        : "兩邊都有資料的日子才算得出來"}
                    </small>
                  </td>
                  <td className="usage-num" data-label="數字">
                    {vertex.gatewayTokenShare !== null ? `${(vertex.gatewayTokenShare * 100).toFixed(1)}%` : "—"}
                  </td>
                </tr>
                <tr>
                  <td>
                    <strong>直接呼叫的原價合計</strong>
                    <small>{vertex.direct.length > 0 ? `${vertex.direct.length} 個軟體有標籤` : "這段期間沒有直接呼叫"}</small>
                  </td>
                  <td className="usage-num" data-label="數字">NT${twd2(directTotal)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </Disclosure>
  );
}
