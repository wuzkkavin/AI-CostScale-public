import Link from "next/link";
import { DataState, Notice } from "@/components/ui";
import { getBridgeStatus, getRoutingInfo } from "@/lib/routing";
import { formatTaipei } from "@/lib/format";
import { bridgeState } from "@/lib/channels-bridge";
import { listConfigCatalog, namesWithoutKey } from "@/lib/keys";
import { groupByProvider } from "@/lib/usage-view";

const BRIDGE_HELP = "/manual#bridge";

/**
 * 通道狀態：閘道與訂閱橋接現在通不通，以及每個模型名稱底下有幾把金鑰。
 * 兩邊都是現場問，不讀設定檔的副本——副本會漂移，真的斷線時看不出來。
 */
export default async function RoutingSection() {
  const [bridge, routing, config] = await Promise.all([getBridgeStatus(), getRoutingInfo(), listConfigCatalog()]);

  // 閘道啟動時已經拿掉沒填的那幾格（scripts/litellm-entry.py），載入幾筆就是幾把，不能再扣一次。
  // 例外是一把都沒填的模型：閘道會原樣載入，要算成 0 把。
  const without = namesWithoutKey(config.entries);
  const groups = routing.groups.map((g) => ({ ...g, keys: !g.viaBridge && without.has(g.name) ? 0 : g.deployments }));
  const pooled = groups.filter((g) => g.keys > 1).sort((a, b) => b.keys - a.keys || a.name.localeCompare(b.name));
  const curated = groups.filter((g) => g.keys === 1 && !g.passthrough);
  const noKey = groups.filter((g) => g.keys < 1);
  const passthrough = routing.groups.filter((g) => g.passthrough);
  const state = bridgeState({
    reachable: bridge.reachable,
    configured: process.env.BRIDGE_CONFIGURED === "1",
  });

  return (
    <>
      <section className="block tight">
        <div className="ledger-strip usage-strip">
          <div className="ledger-cell">
            <h2 className="usage-figlabel">閘道</h2>
            <div className={`hero-figure ${routing.ok ? "usage-good" : "usage-bad"}`}>{routing.ok ? "通" : "不通"}</div>
            <div className="ledger-note">
              {routing.ok
                ? `目前載入 ${routing.totalDeployments} 個模型設定`
                : "所有軟體現在都叫不到模型"}
            </div>
          </div>
          <div className="ledger-cell">
            <h2 className="usage-figlabel">訂閱橋接（選用）</h2>
            <div className={`stat-figure ${state === "up" ? "usage-good" : state === "down" ? "usage-bad" : "usage-muted"}`}>
              {state === "up" ? "通" : state === "down" ? "不通" : "未啟用"}
            </div>
            <div className="ledger-note">
              {state === "up" ? (
                "可以用訂閱額度呼叫模型"
              ) : state === "down" ? (
                "sub- 開頭的模型現在全部不能用"
              ) : (
                <>
                  讓軟體改用你的訂閱額度，不裝不影響其他功能。<Link href={BRIDGE_HELP}>看怎麼啟用</Link>
                </>
              )}
            </div>
          </div>
          <div className="ledger-cell">
            <h2 className="usage-figlabel">橋接執行中／排隊中</h2>
            <div className={`stat-figure${bridge.running === null ? " dash" : ""}`}>
              {bridge.running ?? "—"}／{bridge.queued ?? "—"}
            </div>
            <div className="ledger-note">橋接一次只處理一個請求，其餘排隊</div>
          </div>
          <div className="ledger-cell">
            <h2 className="usage-figlabel">檢查時間</h2>
            <div className="usage-when">{formatTaipei(bridge.checkedAt, true)}</div>
            <div className="ledger-note">每次打開這一段都會重新檢查</div>
          </div>
        </div>
      </section>

      {!routing.ok ? (
        <section className="block tight">
          <DataState kind="error" what="閘道的模型清單">
            <p>先確認閘道有沒有在執行，再按「重新載入」。技術訊息：{routing.error}</p>
          </DataState>
        </section>
      ) : null}

      {state === "down" ? (
        <section className="block tight">
          <Notice tone="error" title="連不上訂閱橋接">
            先確認裝橋接的那台電腦有開機、有登入。仍然不通時，照說明頁的
            <Link href="/manual#troubleshooting">「打不通的時候」</Link>檢查。
            {bridge.error ? <> 技術訊息：{bridge.error}</> : null}
          </Notice>
        </section>
      ) : null}

      {state === "up" ? (
        <section className="block tight">
          <div className="panel">
            <div className="usage-head">
              <h2 className="panel-title">訂閱通道（{bridge.providers.length} 條）</h2>
              <p>這些模型用的是你的訂閱額度，不另外計費。</p>
            </div>
            {bridge.providers.length === 0 ? (
              <DataState kind="empty" title="橋接沒有回報任何通道" link={{ href: BRIDGE_HELP, label: "看說明頁怎麼設定" }}>
                橋接連得上，但還沒有任何可用的訂閱工具。到裝橋接的那台電腦確認工具已經登入。
              </DataState>
            ) : (
              <div className="table-scroll" tabIndex={0} role="region" aria-label="訂閱通道">
                <table className="ledger usage-table">
                  <thead>
                    <tr>
                      <th>模型名稱</th>
                      <th>代為執行的工具</th>
                      <th>功能</th>
                      <th className="usage-num">這一分鐘／每分鐘上限</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bridge.providers.map((p) => {
                      const pct =
                        p.rpmLimit && p.recentMinute !== null
                          ? Math.min(100, Math.round((p.recentMinute / p.rpmLimit) * 100))
                          : null;
                      return (
                        <tr key={p.name}>
                          <td><strong>{p.name}</strong></td>
                          <td data-label="代為執行的工具">{p.cli || "—"}</td>
                          <td data-label="功能">{p.endpoints.length > 0 ? `${p.endpoints.length} 種功能` : "對話"}</td>
                          <td className="usage-num" data-label="這一分鐘／每分鐘上限">
                            {p.recentMinute ?? "—"}／{p.rpmLimit ?? "—"}
                            {pct !== null ? `（${pct}%）` : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      ) : null}

      {routing.ok ? (
        <>
          <section className="block tight">
            <div className="panel">
              <div className="usage-head">
                <h2 className="panel-title">有多把金鑰輪流用的模型</h2>
                <p>每次隨機挑一把，沒有先後順序，所以額度會平均用掉。</p>
              </div>
              {pooled.length === 0 ? (
                <DataState kind="empty" title="目前沒有模型用到兩把以上的金鑰" link={{ href: "/keys", label: "到「金鑰與模型」新增金鑰" }}>
                  同一個模型名稱加上第二把金鑰之後，兩把會輪流使用，比較不容易因為用量太快被擋。
                </DataState>
              ) : (
                <div className="table-scroll" tabIndex={0} role="region" aria-label="有多把金鑰輪流用的模型">
                  <table className="ledger usage-table">
                    <thead>
                      <tr>
                        <th>模型名稱</th>
                        <th>供應商</th>
                        <th className="usage-num">金鑰</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pooled.map((g) => (
                        <tr key={g.name}>
                          <td><strong>{g.name}</strong></td>
                          <td data-label="供應商">{g.providers.join("、")}</td>
                          <td className="usage-num" data-label="金鑰">{g.keys} 把</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          <section className="block tight">
            <div className="panel">
              <div className="usage-head">
                <h2 className="panel-title">只有一把金鑰的模型（{curated.length} 個）</h2>
                <p>
                  那把金鑰用完或失效，這個模型就不能用。閘道不會自動改用別家，要換哪一家由你的軟體決定。
                </p>
              </div>
              {curated.length === 0 ? (
                <DataState kind="empty" title="沒有這種模型">所有逐一設定的模型都有兩把以上的金鑰。</DataState>
              ) : (
                <dl className="usage-models">
                  {groupByProvider(curated).map((g) => (
                    <div key={g.provider}>
                      <dt>
                        {g.provider}
                        <span>{g.items.length} 個{g.items.some((m) => m.viaBridge) ? "，橋接不通時不能用" : ""}</span>
                      </dt>
                      <dd>
                        <ul>
                          {g.items.map((m) => (
                            <li key={m.name}>{m.name}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {noKey.length > 0 ? (
                <p className="usage-note">
                  還有 {noKey.length} 個模型還沒填金鑰，現在不能用：{noKey.map((g) => g.name).join("、")}。要用再到
                  <Link href="/keys">「金鑰與模型」</Link>新增金鑰。
                </p>
              ) : null}
              {passthrough.length > 0 ? (
                <p className="usage-note">
                  另外有 {passthrough.length} 個模型是整家供應商一次開放的，沒有逐一設定，這裡不列。
                </p>
              ) : null}
            </div>
          </section>
        </>
      ) : null}
    </>
  );
}
