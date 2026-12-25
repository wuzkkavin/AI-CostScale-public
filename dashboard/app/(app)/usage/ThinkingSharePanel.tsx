import type { AppModelUsage } from "@/lib/db";
import { DataState, Disclosure } from "@/components/ui";
import { isLoadFailed } from "@/lib/load-state";
import { splitTop, twdText, usdText } from "@/lib/usage-view";

type Line = {
  key: string;
  appName: string;
  model: string;
  names: string[];
  completion: number;
  reasoning: number;
  reportedCalls: number;
  reasoningCostUsd: number;
  appSpendUsd: number;
};

const FLAG_SHARE = 0.5;
const FLAG_COST_USD = 0.1;

function tok(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

/** 同一軟體同一實際模型的不同部署名合併成一列；只留 30 天內有輸出的。 */
function buildLines(usage: AppModelUsage): Line[] {
  const appSpend = new Map<number, number>();
  for (const r of usage.rows) appSpend.set(r.appId, (appSpend.get(r.appId) ?? 0) + r.spendUsd);

  const map = new Map<string, Line>();
  for (const r of usage.rows) {
    const key = `${r.appId}|${r.model}`;
    let l = map.get(key);
    if (!l) {
      l = {
        key,
        appName: r.appName,
        model: r.model,
        names: [],
        completion: 0,
        reasoning: 0,
        reportedCalls: 0,
        reasoningCostUsd: 0,
        appSpendUsd: appSpend.get(r.appId) ?? 0,
      };
      map.set(key, l);
    }
    if (r.modelGroup && !l.names.includes(r.modelGroup)) l.names.push(r.modelGroup);
    l.completion += r.completionTokens;
    l.reasoning += r.reasoningTokens;
    l.reportedCalls += r.reasoningReportedCalls;
    l.reasoningCostUsd += r.reasoningCostUsd;
  }
  return [...map.values()]
    .filter((l) => l.completion > 0)
    .sort((a, b) => b.reasoningCostUsd - a.reasoningCostUsd || b.completion - a.completion);
}

const SHOWN = 10;

const bare = (model: string) => model.replace(/^[^/]+\//, "");

/**
 * 思考佔比（2026-10-21）。
 *
 * 純顯示元件，用量由外層取好傳進來（與換模型試算共用同一次查詢）。
 * 「沒有回報思考量」（reasoningReportedCalls 為 0）與「回報了、值為 0」分開放，不可混成 0%。
 */
export default function ThinkingSharePanel({ usage, fx }: { usage: AppModelUsage; fx: number }) {
  const failed = isLoadFailed(usage);
  const lines = failed ? [] : buildLines(usage);
  const reported = lines.filter((l) => l.reportedCalls > 0);
  const silent = lines.filter((l) => l.reportedCalls === 0);
  const { top, rest } = splitTop(reported, SHOWN);

  return (
    <section className="block tight" id="thinking-share">
      <div className="panel">
        <div className="usage-head">
          <h2 className="panel-title">思考佔比</h2>
          <p>模型回答之前自己推理的部分也要付錢，但不會出現在回答裡。標色的列最值得檢查。</p>
        </div>

        {failed ? (
          <DataState kind="error" what="軟體的用量" />
        ) : lines.length === 0 ? (
          <DataState kind="empty" title={`過去 ${usage.days} 天沒有任何軟體產生回答`}>
            軟體用自己的金鑰呼叫模型之後，這裡會列出思考花了多少錢。
          </DataState>
        ) : reported.length === 0 ? (
          <DataState kind="empty" title="目前用到的模型都沒有回報思考量">
            這不代表模型沒有思考，只是閘道沒有收到數字，所以算不出來。
          </DataState>
        ) : (
          <ShareTable lines={top} fx={fx} label="思考佔比" />
        )}

        {rest.length > 0 ? (
          <div className="usage-gap">
            <Disclosure title={`其餘 ${rest.length} 列`} hint="依思考花費由高到低">
              <ShareTable lines={rest} fx={fx} label="思考佔比（其餘）" />
            </Disclosure>
          </div>
        ) : null}
        {silent.length > 0 ? (
          <div className="usage-gap">
            <Disclosure title={`沒有回報思考量的 ${silent.length} 列`} hint="算不出佔比">
              <div className="table-scroll" tabIndex={0} role="region" aria-label="沒有回報思考量的模型">
                <table className="ledger usage-table">
                  <thead>
                    <tr>
                      <th>軟體</th>
                      <th>實際模型</th>
                      <th>模型名稱</th>
                      <th className="usage-num">輸出 token</th>
                    </tr>
                  </thead>
                  <tbody>
                    {silent.map((l) => (
                      <tr key={l.key}>
                        <td><strong>{l.appName}</strong></td>
                        <td data-label="實際模型">{bare(l.model)}</td>
                        <td data-label="模型名稱">{l.names.join("、") || "（未記錄）"}</td>
                        <td className="usage-num" data-label="輸出 token">{tok(l.completion)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Disclosure>
          </div>
        ) : null}

        <p className="usage-note">
          思考佔一半以上、而且花費達 US$0.10 的列會標色。有些模型可以調低或關掉思考，但會影響回答品質，要逐個用途試過再改。
        </p>
      </div>
    </section>
  );
}

function ShareTable({ lines, fx, label }: { lines: Line[]; fx: number; label: string }) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger usage-table">
        <thead>
          <tr>
            <th>軟體與實際模型</th>
            <th className="usage-num">思考佔輸出</th>
            <th className="usage-num">思考／全部輸出 token</th>
            <th className="usage-num">思考花費（實際計費）</th>
            <th className="usage-num">佔該軟體花費</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const share = l.completion > 0 ? l.reasoning / l.completion : 0;
            const flagged = share >= FLAG_SHARE && l.reasoningCostUsd >= FLAG_COST_USD;
            const appShare = l.appSpendUsd > 0 ? l.reasoningCostUsd / l.appSpendUsd : 0;
            return (
              <tr key={l.key} className={flagged ? "row-flagged" : undefined}>
                <td>
                  <strong>{l.appName} · {bare(l.model)}</strong>
                  <small>模型名稱：{l.names.join("、") || "（未記錄）"}</small>
                </td>
                <td className="usage-num" data-label="思考佔輸出">{pct(share)}</td>
                <td className="usage-num" data-label="思考／全部輸出 token">
                  <span>
                    {tok(l.reasoning)}／{tok(l.completion)}
                    <small>看得到的回答 {tok(Math.max(l.completion - l.reasoning, 0))}</small>
                  </span>
                </td>
                <td className="usage-num" data-label="思考花費（實際計費）">
                  <span>
                    {usdText(l.reasoningCostUsd)}
                    <small>約 {twdText(l.reasoningCostUsd * fx)}</small>
                  </span>
                </td>
                <td className="usage-num" data-label="佔該軟體花費">{pct(appShare)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
