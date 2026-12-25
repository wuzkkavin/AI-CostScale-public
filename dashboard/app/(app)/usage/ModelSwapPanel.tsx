import type { AppModelUsage, AppModelUsageRow } from "@/lib/db";
import type { LiveDeployment } from "@/lib/keys";
import { DataState, Disclosure } from "@/components/ui";
import { isLoadFailed } from "@/lib/load-state";
import { rangeText, splitTop, twdText, usdText } from "@/lib/usage-view";

/**
 * configNames＝設定檔裡明寫的部署名。閘道的 /model/info 會把萬用規則（gemini-*）展開成
 * LiteLLM 知道的每一支型號，那些多半是這個 GCP 專案沒開通的，不能當候選（同 keys.ts 的處理）。
 */
export type ModelSwapGateway = { live: LiveDeployment[]; configNames: string[]; failed: boolean };

type Candidate = {
  backendModel: string;
  names: string[];
  inPerM: number;
  outPerM: number;
  cachePerM: number;
};

type Estimate = Candidate & { low: number; high: number; current: boolean };

type AppSummary = {
  appId: number;
  name: string;
  actual: number;
  models: { model: string; spend: number }[];
  prompt: number;
  cached: number;
  completion: number;
  reasoning: number;
};

function pct(n: number): string {
  const v = Math.round(n * 100);
  return `${v > 0 ? "+" : ""}${v}%`;
}

function isExcludedName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    !name ||
    n.startsWith("sub-") ||
    name.includes("*") ||
    n === "gemini-flash-free" ||
    n.includes("image") ||
    n.includes("embedding") ||
    n === "openrouter-auto"
  );
}

/** 把閘道的部署合併成「一個底層模型一列」，排除免費、生圖、嵌入、單價不固定與拿不到單價的。 */
function buildCandidates(live: LiveDeployment[], configNames: string[]): Candidate[] {
  const configured = new Set(configNames);
  const byModel = new Map<string, Candidate>();
  for (const d of live) {
    if (!configured.has(d.modelName) || isExcludedName(d.modelName) || !d.backendModel) continue;
    const bm = d.backendModel.toLowerCase();
    if (bm.includes("image") || bm.includes("embedding") || bm.includes("sub-")) continue;
    if (!(d.effInputPerMTok > 0) || !(d.effOutputPerMTok > 0)) continue;
    const hit = byModel.get(d.backendModel);
    if (hit) {
      if (!hit.names.includes(d.modelName)) hit.names.push(d.modelName);
      continue;
    }
    byModel.set(d.backendModel, {
      backendModel: d.backendModel,
      names: [d.modelName],
      inPerM: d.effInputPerMTok,
      outPerM: d.effOutputPerMTok,
      cachePerM: d.cacheReadPerMTok != null && d.cacheReadPerMTok >= 0 ? d.cacheReadPerMTok : d.effInputPerMTok,
    });
  }
  return [...byModel.values()];
}

function summarize(rows: AppModelUsageRow[]): AppSummary[] {
  const map = new Map<number, AppSummary>();
  for (const r of rows) {
    // 訂閱通道不按 token 計費，不納入「如果換成付費模型」的基準
    if (r.modelGroup.toLowerCase().startsWith("sub-") || r.model.toLowerCase().includes("sub-")) continue;
    let s = map.get(r.appId);
    if (!s) {
      s = { appId: r.appId, name: r.appName, actual: 0, models: [], prompt: 0, cached: 0, completion: 0, reasoning: 0 };
      map.set(r.appId, s);
    }
    s.actual += r.spendUsd;
    s.prompt += r.promptTokens;
    s.cached += r.cachedPromptTokens;
    s.completion += r.completionTokens;
    s.reasoning += r.reasoningTokens;
    const m = s.models.find((x) => x.model === r.model);
    if (m) m.spend += r.spendUsd;
    else s.models.push({ model: r.model, spend: r.spendUsd });
  }
  return [...map.values()].filter((s) => s.actual > 0).sort((a, b) => b.actual - a.actual);
}

function estimate(s: AppSummary, c: Candidate): { low: number; high: number } {
  const cached = Math.min(s.cached, s.prompt);
  const inputCost = ((s.prompt - cached) * c.inPerM + cached * c.cachePerM) / 1_000_000;
  const high = inputCost + (s.completion * c.outPerM) / 1_000_000;
  const low = inputCost + (Math.max(s.completion - s.reasoning, 0) * c.outPerM) / 1_000_000;
  return { low, high };
}

const SHOWN_APPS = 10;
const SHOWN_CANDIDATES = 7;

const bare = (model: string) => model.replace(/^[^/]+\//, "");

/**
 * 換模型試算（2026-10-21）。
 *
 * 用過去 30 天每個軟體實際送出的 token 套上其他模型的單價。純顯示元件：
 * 用量與單價都由外層取好傳進來，讀不到時整個面板寫「讀不到」，不補一份看起來正常的空表。
 */
export default function ModelSwapPanel({
  usage,
  gateway,
  fx,
}: {
  usage: AppModelUsage;
  gateway: ModelSwapGateway;
  fx: number;
}) {
  const failed = isLoadFailed(usage) ? "軟體的用量" : gateway.failed ? "閘道上的模型單價" : null;
  const candidates = failed ? [] : buildCandidates(gateway.live, gateway.configNames);
  const apps = failed ? [] : summarize(usage.rows);
  const { top, rest } = splitTop(apps, SHOWN_APPS);
  const row = (s: AppSummary) => <SwapRow key={s.appId} app={s} candidates={candidates} fx={fx} />;

  return (
    <section className="block tight" id="model-swap">
      <div className="panel">
        <div className="usage-head">
          <h2 className="panel-title">換模型試算</h2>
          <p>同樣的用量改用別的模型，大約要花多少。點軟體名稱看全部選項。</p>
        </div>

        {failed ? (
          <DataState kind="error" what={failed} />
        ) : apps.length === 0 ? (
          <DataState kind="empty" title={`過去 ${usage.days} 天沒有軟體花到錢`} link={{ href: "/apps", label: "到「軟體」看金鑰有沒有接好" }}>
            軟體用自己的金鑰呼叫付費模型之後，這裡會算出換模型的價差。
          </DataState>
        ) : candidates.length === 0 ? (
          <DataState kind="empty" title="沒有其他付費模型可以比" link={{ href: "/keys", label: "到「金鑰與模型」新增模型" }}>
            閘道上目前沒有查得到單價的付費模型。新增之後這裡就會列出價差。
          </DataState>
        ) : (
          <>
            <div className="usage-swap">
              <div className="usage-swap-cols usage-swap-head" aria-hidden="true">
                <span>軟體</span>
                <span>現在花費（實際計費）</span>
                <span>最便宜的換法</span>
                <span>換過去約（估算）</span>
                <span>增減</span>
              </div>
              {top.map(row)}
            </div>
            {rest.length > 0 ? (
              <div className="usage-gap">
                <Disclosure title={`其餘 ${rest.length} 個軟體`} hint="依花費由高到低">
                  <div className="usage-swap">{rest.map(row)}</div>
                </Disclosure>
              </div>
            ) : null}
          </>
        )}

        <p className="usage-note">
          只比價錢，沒有比回答品質，換之前先試用。金額有範圍時，低的是新模型完全不思考，高的是思考量跟現在一樣。免費、訂閱、生圖模型不列。
        </p>
      </div>
    </section>
  );
}

function SwapRow({ app: s, candidates, fx }: { app: AppSummary; candidates: Candidate[]; fx: number }) {
  const all: Estimate[] = candidates.map((c) => ({
    ...c,
    ...estimate(s, c),
    current: s.models.some((m) => m.model === c.backendModel),
  }));
  const others = all.filter((e) => !e.current).sort((a, b) => a.high - b.high);
  const cheapest = others[0];
  const shown = [...all.filter((e) => e.current).sort((a, b) => b.high - a.high), ...others.slice(0, SHOWN_CANDIDATES)];
  const cost = (e: Estimate) => `約 ${rangeText(usdText(e.low), usdText(e.high))}`;
  const twd = (e: Estimate) => `約 ${rangeText(twdText(e.low * fx), twdText(e.high * fx))}`;
  const change = (e: Estimate) => rangeText(pct((e.low - s.actual) / s.actual), pct((e.high - s.actual) / s.actual));
  const using = [...s.models]
    .filter((m) => m.spend > 0)
    .sort((a, b) => b.spend - a.spend)
    .map((m) => bare(m.model))
    .join("、");

  return (
    <details className="usage-swap-row">
      <summary className="usage-swap-cols">
        <span className="usage-swap-app">
          {s.name}
          <small>現在用 {using}</small>
        </span>
        <span className="usage-swap-num">
          <span className="usage-label">現在花費（實際計費）</span>
          <span>
            {usdText(s.actual)}
            <small>約 {twdText(s.actual * fx)}</small>
          </span>
        </span>
        {cheapest ? (
          <>
            <span className="usage-swap-model">
              <span className="usage-label">最便宜的換法</span>
              <span>{bare(cheapest.backendModel)}</span>
            </span>
            <span className="usage-swap-num">
              <span className="usage-label">換過去約（估算）</span>
              <span>
                {cost(cheapest)}
                <small>{twd(cheapest)}</small>
              </span>
            </span>
            <span className="usage-swap-num">
              <span className="usage-label">增減</span>
              <span className={cheapest.high < s.actual ? "usage-good" : undefined}>{change(cheapest)}</span>
            </span>
          </>
        ) : (
          <span className="usage-swap-model">沒有別的模型可以比</span>
        )}
      </summary>
      <div className="usage-swap-body">
        <div className="table-scroll" tabIndex={0} role="region" aria-label={`換模型試算：${s.name}`}>
          <table className="ledger usage-table">
            <thead>
              <tr>
                <th>實際模型</th>
                <th>說明</th>
                <th className="usage-num">過去 30 天約（估算）</th>
                <th className="usage-num">增減</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.backendModel}>
                  <td>
                    <strong>{bare(e.backendModel)}</strong>
                    <small>模型名稱：{e.names.join("、")}</small>
                  </td>
                  <td data-label="說明">{e.current ? "目前在用" : e === cheapest ? "最便宜" : "可以換"}</td>
                  <td className="usage-num" data-label="過去 30 天約（估算）">
                    <span>
                      {cost(e)}
                      <small>{twd(e)}</small>
                    </span>
                  </td>
                  <td className="usage-num" data-label="增減">{change(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}
