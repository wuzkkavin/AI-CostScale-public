import Link from "next/link";
import type { AllSourceTokens, AppRow, UsageSummary } from "@/lib/db";
import { ButtonLink, DataState, Disclosure } from "@/components/ui";
import { formatTokensZh, formatUsd } from "@/lib/format";
import { rankApps, type SubUse } from "@/lib/home-view";
import { isSubModel } from "@/lib/key-models";
import { isLoadFailed } from "@/lib/load-state";
import { foldTop, roundPercents } from "@/lib/usage-rank";

/** 花在哪些軟體。 */
export function AppRanking({
  summary,
  apps,
  subUse,
  exportQs,
}: {
  summary: UsageSummary;
  apps: AppRow[];
  subUse: SubUse[];
  exportQs: string;
}) {
  // 軟體清單讀不到時，全部金鑰都會對不到名字、被當成「不在清單裡」，所以整塊都不能顯示。
  const failed = !summary.available || isLoadFailed(apps);
  const r = failed ? null : rankApps(apps, summary.byApiKey, 8);
  const subTokens = (id: number) => subUse.reduce((n, u) => (u.appId === id ? n + u.tokens : n), 0);
  return (
    <div className="panel">
      <div className="home-head home-head-row">
        <div>
          <h2 className="panel-title">花在哪些軟體</h2>
          <p>
            經過閘道的實際計費，由高到低。直接呼叫 Google 的不在這裡，看<Link href="/usage/billing">「GCP 帳單」</Link>。
          </p>
        </div>
        <ButtonLink size="sm" href={`/api/usage/export?${exportQs}`} prefetch={false} download>
          匯出 CSV
        </ButtonLink>
      </div>
      {!r ? (
        <DataState kind="error" what="各軟體的花費" />
      ) : r.empty ? (
        <DataState kind="empty" title="這段期間沒有軟體用過" link={{ href: "/apps", label: "到「軟體」新增軟體" }}>
          新增軟體、把金鑰貼進去呼叫一次，這裡就會排出誰花最多。
        </DataState>
      ) : (
        <>
          <ol className="home-rank">
            {r.top.map((row) => (
              <Rank key={row.id} name={row.name} row={row} subTokens={subTokens(row.id)} max={r.max} />
            ))}
            {r.other ? (
              <Rank name={`其他 ${r.other.count} 個軟體`} note={r.other.rows.map((x) => x.name).join("、")} row={r.other} max={r.max} muted />
            ) : null}
            {r.archived ? <Rank name={`已封存的軟體（${r.archived.count} 個）`} row={r.archived} max={r.max} muted /> : null}
            {r.unknown ? (
              <Rank
                name={`未歸戶（${r.unknown.count} 把金鑰）`}
                note="對不到任何軟體的金鑰，例如測試時發的"
                row={r.unknown}
                max={r.max}
                muted
              />
            ) : null}
          </ol>
          {r.archived ? (
            <Disclosure title="已封存的是哪幾個" hint={`${r.archived.count} 個`}>
              <ul className="home-lines">
                {r.archived.rows.map((x) => (
                  <li key={x.id}>
                    <span>
                      <strong>{x.name}</strong>
                      <small>{x.description || "（沒有描述）"}</small>
                    </span>
                    <span className="home-figure">
                      US${formatUsd(x.spend, 4)}
                      <small>{formatTokensZh(x.tokens)} token</small>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="home-note">封存之後紀錄會留著，過去的花費才對得回來。</p>
            </Disclosure>
          ) : null}
        </>
      )}
    </div>
  );
}

function Rank({
  name,
  note,
  row,
  subTokens = 0,
  max,
  muted = false,
}: {
  name: string;
  note?: string;
  row: { spend: number; tokens: number };
  /** 其中走訂閱的 token，不計入花費。 */
  subTokens?: number;
  max: number;
  muted?: boolean;
}) {
  return (
    <li className={muted ? "home-muted" : undefined}>
      <span className="home-rank-name">
        {name}
        {note ? <small>{note}</small> : null}
      </span>
      <span className="home-rank-tokens">
        {formatTokensZh(row.tokens)} token
        {subTokens > 0 ? <small>其中訂閱 {formatTokensZh(subTokens)}</small> : null}
      </span>
      <span className="home-rank-amt">US${formatUsd(row.spend)}</span>
      <span className="rankbar" aria-hidden="true">
        <i style={{ width: `${(row.spend / max) * 100}%` }} />
      </span>
    </li>
  );
}

const MIX_COLORS = ["var(--accent)", "var(--c-sub)", "var(--c-free)", "var(--c-4)", "var(--c-5)"];

/** 軟體用掉的訂閱額度。rows 是 null 代表讀不到；沒有軟體走訂閱時整塊不顯示。 */
export function SubscriptionUse({ rows }: { rows: SubUse[] | null }) {
  if (rows?.length === 0) return null;
  return (
    <div className="panel" id="subscription-use">
      <div className="home-head">
        <h2 className="panel-title">軟體用掉的訂閱額度</h2>
        <p>
          用的是你的月費方案，不另外收費，所以不在上面的花費裡。只算成功的，失敗的呼叫有時也會用掉額度。還剩多少看
          <a href="#subscription-quota">「訂閱額度還剩多少」</a>。
        </p>
      </div>
      {!rows ? (
        <DataState kind="error" what="軟體用掉的訂閱額度" />
      ) : (
        <ul className="home-lines">
          {rows.map((r) => (
            <li key={`${r.appId}-${r.source}`}>
              <span>
                <strong>{r.app}</strong>
                <small>{r.source}</small>
              </span>
              <span className="home-figure">
                {r.calls.toLocaleString("en-US")} 次
                <small>{formatTokensZh(r.tokens)} token</small>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 花在哪些模型。走訂閱的花費是 0，不列在這裡。hasSubUse：「軟體用掉的訂閱額度」那一塊有沒有顯示。 */
export function ModelMix({ summary, hasSubUse }: { summary: UsageSummary; hasSubUse: boolean }) {
  const paid = summary.byModel.filter((m) => !isSubModel(m.model));
  const { top, other } = foldTop(paid, MIX_COLORS.length);
  const parts = top.map((m, i) => ({ name: m.model, spend: m.spend, color: MIX_COLORS[i] }));
  if (other) parts.push({ name: `其他 ${other.count} 種模型`, spend: other.spend, color: "var(--muted)" });
  const pcts = roundPercents(parts.map((p) => p.spend));
  const total = parts.reduce((n, p) => n + p.spend, 0) || 1;
  return (
    <div className="panel">
      <div className="home-head">
        <h2 className="panel-title">花在哪些模型</h2>
        <p>
          {summary.available && parts.length > 0 ? `用了 ${paid.length} 種模型，實際計費。` : "經過閘道的實際計費。"}
          {hasSubUse ? (
            <>
              走訂閱的不收費，看<a href="#subscription-use">「軟體用掉的訂閱額度」</a>。
            </>
          ) : null}
        </p>
      </div>
      {!summary.available ? (
        <DataState kind="error" what="各模型的花費" />
      ) : parts.length === 0 && hasSubUse ? (
        <DataState kind="empty" title="這段期間用的都是訂閱">沒有另外計費的模型。</DataState>
      ) : parts.length === 0 ? (
        <DataState kind="empty" title="這段期間沒有用過模型">
          有軟體呼叫過之後，這裡會列出錢花在哪些模型。
        </DataState>
      ) : (
        <>
          <div className="stackbar" aria-hidden="true">
            {parts.map((p) => (
              <i key={p.name} style={{ width: `${(p.spend / total) * 100}%`, background: p.color }} />
            ))}
          </div>
          <ul className="home-mix">
            {parts.map((p, i) => (
              <li key={p.name}>
                <span className="dotk" style={{ background: p.color }} />
                <span className="home-mix-name">{p.name}</span>
                <span className="home-mix-pct">{pcts[i]}%</span>
                <span className="home-figure">US${formatUsd(p.spend)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** 總 token 的來源。閘道以外的兩項來自電腦上的對話紀錄。 */
export function TokenSources({ tokens, available }: { tokens: AllSourceTokens; available: boolean }) {
  const rows = [
    {
      name: "經過閘道的軟體",
      note: tokens.gatewayViaCli > 0 ? `其中 ${formatTokensZh(tokens.gatewayViaCli)}用的是 Claude Code 或 Codex 訂閱` : null,
      value: tokens.gateway,
    },
    { name: "Claude Code", note: null, value: tokens.claudeAll },
    { name: "Codex", note: null, value: tokens.codexAll },
  ];
  return (
    <div className="panel">
      <div className="home-head">
        <h2 className="panel-title">token 用在哪裡</h2>
        <p>
          後兩項是沒經過閘道、直接在電腦上用的，走訂閱，不算在上面的花費。同一批用量只算一次。
          <Link href="/usage">看用量明細</Link>
        </p>
      </div>
      {!available || isLoadFailed(tokens) ? (
        <DataState kind="error" what="token 用量" />
      ) : (
        <ul className="home-lines">
          {rows.map((r) => (
            <li key={r.name}>
              <span>
                {r.name}
                {r.note ? <small>{r.note}</small> : null}
              </span>
              <span className="home-figure">{formatTokensZh(r.value)} token</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
