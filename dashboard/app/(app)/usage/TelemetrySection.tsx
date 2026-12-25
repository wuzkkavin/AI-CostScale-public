import { DataState, Disclosure } from "@/components/ui";
import {
  getOtelSummary,
  getCliGatewayOverlap,
  getCliUsageSummary,
  getUsageSummary,
  combineAllSourceTokens,
} from "@/lib/db";
import { formatTokensZh, formatTaipei } from "@/lib/format";
import { dashboardUrl, installDir } from "@/lib/public-urls";
import { coverageTokens } from "@/lib/channels-coverage";
import { getRecentCodexSessions } from "@/lib/channels-codex-sessions";
import { anyLoadFailed, isLoadFailed } from "@/lib/load-state";
import { splitTop } from "@/lib/usage-view";

// 三套訂閱制 CLI。key 用來比對遙測的來源字串（由 CLI 的 OTLP service.name 決定，包含關鍵字即可）；
// fileSource 是本機紀錄檔回報用的來源名，要與 combineAllSourceTokens 取的一致。
//
// note 是「這一列為什麼是空的」，不要讓人以為空白就是壞掉。
const CLIS = [
  {
    key: "claude",
    fileSource: "claude-code-local",
    label: "Claude Code",
    sub: "Claude 訂閱的指令列工具",
    note: "照下方「把電腦上的用量接進來」做一次，下次使用就會出現",
  },
  {
    key: "codex",
    fileSource: "codex-cli",
    label: "Codex CLI",
    sub: "ChatGPT 訂閱的指令列工具",
    note: "要在那台電腦安裝回報程式，見下方「把電腦上的用量接進來」",
  },
  {
    key: "gemini",
    fileSource: "gemini-cli",
    label: "Gemini CLI",
    sub: "Google AI 訂閱的指令列工具",
    note: "部分個人帳號已無法使用這支工具，那種情況不會有資料",
  },
];

const SHOWN_MODELS = 8;

export default async function TelemetrySection({
  from,
  to,
}: {
  /**
   * 查詢區間，由外層頁面用 resolveRange 統一解析 searchParams 後傳進來。
   * 半開區間 [from, to)——`to` 是不含的那一天，跟站上其他查詢同一個慣例。
   */
  from: string;
  to: string;
}) {
  const [otel, cli, gateway, codexRecent, overlap] = await Promise.all([
    getOtelSummary(new Date(from), new Date(to)),
    getCliUsageSummary(new Date(from), new Date(to)),
    getUsageSummary(new Date(from), new Date(to)),
    getRecentCodexSessions(new Date(from), new Date(to)),
    getCliGatewayOverlap(new Date(from), new Date(to)),
  ]);

  // 兩條進料路徑：遙測（OTLP）與本機紀錄檔回報。
  // 涵蓋狀態要同時看兩邊，否則只走紀錄檔的來源有資料了還會顯示「尚未收到」。
  const coverage = CLIS.map((c) => {
    const viaOtel = otel.sources.find((s) => s.source.toLowerCase().includes(c.key));
    const viaFile = cli.bySource.find((s) => s.source === c.fileSource);
    const times = [viaOtel?.lastSeen, viaFile?.lastEventAt].filter((d): d is Date => !!d);
    return {
      ...c,
      seen: !!viaOtel || !!viaFile,
      lastSeen: times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null,
      tokens: coverageTokens(
        viaFile?.totalTokens ?? null,
        otel.rows.filter((r) => r.source.toLowerCase().includes(c.key))
      ),
      via: viaFile ? "回報程式" : viaOtel ? "工具直接送" : null,
    };
  });

  const codex = cli.bySource.find((s) => s.source === "codex-cli") ?? null;
  // 與總覽那一格同一支函式、同一組輸入：閘道＋Claude Code 紀錄檔＋Codex 紀錄檔，同一批用量只算一次。
  const allTokens = combineAllSourceTokens(gateway.totalTokens, cli, overlap);
  const dashboard = dashboardUrl();
  const envDir = installDir();

  const totalsFailed = anyLoadFailed(gateway, cli, overlap);
  const { top, rest } = splitTop(otel.rows, SHOWN_MODELS);
  // 過了重新計算的時間，收到的就是上一週的數字，不能當成這一週的。
  const quotaExpired = codex?.quotaResetsAt != null && codex.quotaResetsAt.getTime() <= new Date().getTime();
  const quota = quotaExpired ? null : (codex?.quotaUsedPct ?? null);

  return (
    <>
      <section className="block tight">
        {totalsFailed ? (
          <DataState kind="error" what="用量" />
        ) : (
          <div className="ledger-strip usage-strip">
            <div className="ledger-cell">
              <h2 className="usage-figlabel">全部 token<span>（所有來源）</span></h2>
              {/* 工具直接送的那一份不加進來：它和回報程式送的是同一批用量，加了 Claude Code 會算兩次。 */}
              <div className="hero-figure">{formatTokensZh(allTokens.all)}</div>
              <dl className="note-rows">
                <dt>閘道</dt>
                <dd>{formatTokensZh(allTokens.gateway)}</dd>
                <dt>Claude Code</dt>
                <dd>{formatTokensZh(allTokens.claudeAll)}</dd>
                <dt>Codex</dt>
                <dd>{formatTokensZh(allTokens.codexAll)}</dd>
                <dt className="sep">合計</dt>
                <dd className="sep">{formatTokensZh(allTokens.all)}</dd>
              </dl>
            </div>
            <div className="ledger-cell">
              <h2 className="usage-figlabel">其中重複讀取的舊內容</h2>
              <div className="stat-figure">{formatTokensZh(allTokens.claudeCached + allTokens.codexCached)}</div>
              <div className="ledger-note">
                Claude Code 與 Codex 每一輪都會重讀前面的對話，所以總量看起來很大。這裡不含閘道另外計費的部分。
              </div>
            </div>
            <div className="ledger-cell">
              <h2 className="usage-figlabel">有送資料進來的工具</h2>
              {isLoadFailed(otel) ? (
                <div className="stat-figure dash">—</div>
              ) : (
                <div className="stat-figure">
                  {coverage.filter((c) => c.seen).length}／{CLIS.length}
                </div>
              )}
              <div className="ledger-note">Claude Code、Codex、Gemini 三種</div>
            </div>
            <div className="ledger-cell">
              <h2 className="usage-figlabel">Codex 本週額度已用</h2>
              <div className={`stat-figure${quota === null ? " dash" : quota >= 90 ? " usage-bad" : quota >= 70 ? " usage-warn" : " usage-good"}`}>
                {quota === null ? "—" : `${quota.toFixed(0)}%`}
              </div>
              <div className="ledger-note">
                {quotaExpired
                  ? "已經過了重新計算的時間，下次用 Codex 才會更新。"
                  : quota === null
                  ? "還沒有收到額度數字"
                  : `${codex?.planType ?? "?"} 方案，OpenAI 回報的數字${
                      codex?.quotaResetsAt ? `，${formatTaipei(codex.quotaResetsAt)} 重新計算` : ""
                    }`}
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="block tight">
        <div className="panel">
          <div className="usage-head">
            <h2 className="panel-title">訂閱工具的用量有沒有進來</h2>
            <p>只收用了多少 token 與模型名稱，不收對話內容，也不收登入資料。</p>
          </div>
          {anyLoadFailed(otel, cli) ? (
            <DataState kind="error" what="工具的回報狀態" />
          ) : (
            <div className="table-scroll" tabIndex={0} role="region" aria-label="訂閱工具的回報狀態">
              <table className="ledger usage-table">
                <thead>
                  <tr>
                    <th>工具</th>
                    <th>狀態</th>
                    <th className="usage-num">這段期間的 token</th>
                    <th className="usage-num">最後收到</th>
                  </tr>
                </thead>
                <tbody>
                  {coverage.map((c) => (
                    <tr key={c.key}>
                      <td>
                        <strong>{c.label}</strong>
                        <small>{c.seen ? c.sub : c.note}</small>
                      </td>
                      <td data-label="狀態">
                        <span className={c.seen ? "usage-good" : "usage-muted"}>
                          {c.seen ? `已收到（${c.via}）` : "還沒收到"}
                        </span>
                      </td>
                      <td className="usage-num" data-label="這段期間的 token">{c.seen ? formatTokensZh(c.tokens) : "—"}</td>
                      <td className="usage-num" data-label="最後收到">{c.lastSeen ? formatTaipei(c.lastSeen) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="usage-note">
            標「工具直接送」的列還沒裝回報程式，它的量不算在上面的總 token 裡。
            {allTokens.gatewayViaCli > 0
              ? `這裡是電腦回報的全部，其中 ${formatTokensZh(allTokens.gatewayViaCli)}是軟體經過閘道用的，上面已經算在「閘道」，所以這裡的數字比較大。`
              : null}
          </p>
          <div className="usage-stack">
            <Disclosure id="setup" title="把電腦上的用量接進來" hint="每台電腦做一次，兩個步驟">
              {dashboard ? (
                <ol className="usage-steps">
                  <li>
                    在那台電腦開 PowerShell，貼上這幾行：
                    <pre className="dialog-snippet">{`setx CLAUDE_CODE_ENABLE_TELEMETRY 1
setx OTEL_METRICS_EXPORTER otlp
setx OTEL_EXPORTER_OTLP_PROTOCOL http/json
setx OTEL_EXPORTER_OTLP_ENDPOINT ${dashboard}/api/otel
setx OTEL_EXPORTER_OTLP_HEADERS "Authorization=Bearer <遙測 token>"
setx COSTSCALE_CLI_USAGE_URL ${dashboard}/api/cli-usage`}</pre>
                    把 <code>{"<遙測 token>"}</code> 換成{envDir ? <> <code>{envDir}/.env</code> </> : "你安裝這套軟體的資料夾裡 .env "}
                    中 <code>OTEL_INGEST_TOKEN</code> 那一行的值，沒換就收不到資料。做完關掉 PowerShell。
                  </li>
                  <li>
                    把這套軟體資料夾裡的 <code>collector</code> 整個複製到那台電腦，雙擊裡面的 <code>1-安裝.bat</code>
                    ，照畫面做。它會自動找出 Claude Code 與 Codex，不用系統管理員權限。
                  </li>
                  <li>
                    做完仍然是「還沒收到」時，先確認那台電腦的瀏覽器打得開 {dashboard}。
                  </li>
                </ol>
              ) : (
                <DataState
                  kind="setup"
                  title="還沒設定儀表板的對外網址"
                  link={{ href: "/manual#send-usage", label: "看說明頁怎麼設定" }}
                >
                  其他電腦要知道把資料送到哪裡，所以要先設定網址。設定好再回來，這裡會出現可以直接貼上的指令。
                </DataState>
              )}
            </Disclosure>
          </div>
        </div>
      </section>

      <section className="block tight">
        <div className="panel">
          <div className="usage-head">
            <h2 className="panel-title">依模型看用量</h2>
            <p>工具直接送來的部分{isLoadFailed(otel) ? "" : `，共 ${otel.rows.length} 組`}。跟上面的總 token 有重疊，不要相加。</p>
          </div>
          {isLoadFailed(otel) ? (
            <DataState kind="error" what="各模型的用量" />
          ) : otel.rows.length === 0 ? (
            <DataState kind="empty" title="這段期間沒有收到資料">
              打開上方的「把電腦上的用量接進來」照著做一次，工具下次執行就會開始送。已經做過的話，換一段日期看看。
            </DataState>
          ) : (
            <>
              <ModelTable rows={top} label="依模型看用量" />
              {rest.length > 0 ? (
                <div className="usage-gap">
                  <Disclosure title={`其餘 ${rest.length} 組`}>
                    <ModelTable rows={rest} label="依模型看用量（其餘）" />
                  </Disclosure>
                </div>
              ) : null}
            </>
          )}
          <div className="usage-stack">
            {codexRecent.error ? (
              <DataState kind="error" what=" Codex 的工作紀錄" />
            ) : codex ? (
              <Disclosure
                title={`Codex 最近 ${codexRecent.rows.length} 次工作`}
                hint={`這段期間共 ${codex.sessions} 次，來自 ${codex.hosts.join("、") || "未標示的電腦"}`}
              >
                <div className="table-scroll" tabIndex={0} role="region" aria-label="Codex 每次工作的用量">
                  <table className="ledger usage-table">
                    <thead>
                      <tr>
                        <th>最後使用</th>
                        <th>模型</th>
                        <th>怎麼開的</th>
                        <th className="usage-num">產出</th>
                        <th className="usage-num">重讀舊內容</th>
                        <th className="usage-num">合計</th>
                      </tr>
                    </thead>
                    <tbody>
                      {codexRecent.rows.map((r) => (
                        <tr key={r.sessionId}>
                          <td><strong>{formatTaipei(r.lastEventAt)}</strong></td>
                          <td data-label="模型">{r.model ?? "（未標示）"}</td>
                          <td data-label="怎麼開的">
                            <span>
                              {r.threadSource === "subagent" ? "子代理" : "自己開的"}
                              <small>{r.originator ?? "?"} · {r.sessionId.slice(0, 8)}</small>
                            </span>
                          </td>
                          <td className="usage-num" data-label="產出">{formatTokensZh(r.outputTokens)}</td>
                          <td className="usage-num" data-label="重讀舊內容">{formatTokensZh(r.cachedInputTokens)}</td>
                          <td className="usage-num" data-label="合計">{formatTokensZh(r.totalTokens)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="usage-note">
                  這段期間合計 {formatTokensZh(codex.totalTokens)} token，其中 {formatTokensZh(codex.cachedInputTokens)} 是重讀舊內容。
                  要看它做了多少事，看「產出」那一欄。還在進行的工作，數字會繼續增加。
                </p>
              </Disclosure>
            ) : null}
          </div>
        </div>
      </section>
    </>
  );
}

type OtelRow = Awaited<ReturnType<typeof getOtelSummary>>["rows"][number];

function ModelTable({ rows, label }: { rows: OtelRow[]; label: string }) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger usage-table">
        <thead>
          <tr>
            <th>模型</th>
            <th>來源</th>
            <th className="usage-num">回報次數</th>
            <th className="usage-num">輸入</th>
            <th className="usage-num">輸出</th>
            <th className="usage-num">輸入加輸出</th>
            <th className="usage-num">重讀舊內容</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.source}-${r.model ?? "none"}-${i}`}>
              <td><strong>{r.model ?? "（未標示模型）"}</strong></td>
              <td data-label="來源">{r.source}</td>
              <td className="usage-num" data-label="回報次數">{r.calls.toLocaleString("zh-TW")}</td>
              <td className="usage-num" data-label="輸入">{formatTokensZh(r.inputTokens)}</td>
              <td className="usage-num" data-label="輸出">{formatTokensZh(r.outputTokens)}</td>
              <td className="usage-num" data-label="輸入加輸出">{formatTokensZh(r.inputTokens + r.outputTokens)}</td>
              <td className="usage-num" data-label="重讀舊內容">{formatTokensZh(r.cacheRead)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
