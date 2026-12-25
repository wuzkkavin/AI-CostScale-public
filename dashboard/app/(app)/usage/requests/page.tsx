import Link from "next/link";
import {
  getFeatureUsage,
  getRequestLog,
  REQUEST_MAX_PAGE,
  REQUEST_PAGE_SIZE,
  sanitizeRequestFilters,
  type FeatureUsageRow,
} from "@/lib/db";
import { ButtonLink, DataState, Disclosure, Notice } from "@/components/ui";
import { formatTaipei } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";
import { resolveRange, taipeiDay } from "@/lib/range";
import { pageWindow, requestsHref, splitTop, twdText, usdText } from "@/lib/usage-view";
import HashTarget from "../HashTarget";
import RequestFilter from "./RequestFilter";
import RequestTable, { type RequestRow } from "./RequestTable";
import "../usage.css";
import "./requests.css";

export const metadata = { title: "請求紀錄 · AI CostScale" };
export const dynamic = "force-dynamic";

/** 畫面每頁筆數。查詢固定一次取 REQUEST_PAGE_SIZE 筆，這裡再切成兩頁，一頁才不會太長。 */
const PAGE_SIZE = REQUEST_PAGE_SIZE / 2;
const SHOWN_FEATURES = 4;

type SP = {
  range?: string;
  from?: string;
  to?: string;
  app?: string;
  tag?: string;
  status?: string;
  sort?: string;
  page?: string;
};

function tok(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export default async function RequestsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const params = await searchParams;
  const range = resolveRange(params);
  const win = pageWindow(params.page, PAGE_SIZE, REQUEST_PAGE_SIZE, REQUEST_MAX_PAGE);
  const filters = sanitizeRequestFilters({ ...params, page: String(win.serverPage) });
  const from = new Date(range.from);
  const to = new Date(range.to);
  const [features, log] = await Promise.all([getFeatureUsage(from, to), getRequestLog(from, to, filters)]);

  const logFailed = isLoadFailed(log);
  const pageRows = log.rows.slice(win.offset, win.offset + PAGE_SIZE);
  const totalPages = Math.max(Math.ceil(log.total / PAGE_SIZE), 1);
  const firstNo = (win.page - 1) * PAGE_SIZE + 1;
  const lastNo = firstNo - 1 + pageRows.length;
  const tagOptions =
    filters.tag && !log.tagOptions.includes(filters.tag) ? [filters.tag, ...log.tagOptions] : log.tagOptions;
  // 網址指到已經刪掉的軟體時也要有選項，不然選單會停在「全部」，和清單對不起來
  const apps = log.appOptions.map((a) => ({ value: String(a.id), label: a.status === "active" ? a.name : `${a.name}（已封存）` }));
  if (/^\d+$/.test(filters.app) && !apps.some((a) => Number(a.value) === Number(filters.app))) {
    apps.unshift({ value: filters.app, label: `找不到這個軟體（編號 ${filters.app}）` });
  }
  const query = { ...filters, app: /^\d+$/.test(filters.app) ? String(Number(filters.app)) : filters.app, page: win.page };
  const yesterday = taipeiDay(new Date(new Date().getTime() - 86_400_000));
  const onYesterday = range.fromDay === yesterday && range.toDay === yesterday;
  const filtered = filters.app !== "all" || filters.tag !== "" || filters.status !== "all";

  const rows: RequestRow[] = pageRows.map((r) => ({
    id: r.requestId,
    at: formatTaipei(r.at, true),
    app: r.appName,
    name: r.modelGroup || "（未記錄）",
    model: r.model.replace(/^[^/]+\//, "") || "（未記錄）",
    status: r.status === "success" ? "成功" : r.status === "failure" ? "失敗" : r.status || "—",
    failed: r.status === "failure",
    input: tok(r.promptTokens),
    output: tok(r.completionTokens),
    thinking: r.reasoningTokens === null ? "沒有回報" : tok(r.reasoningTokens),
    cost: usdText(r.spendUsd),
    failure: r.failure,
    tags: r.tags.join("、") || "（沒有標籤）",
    agent: r.userAgent.map((a) => a.replace(/^user-agent:\s*/i, "")).join("、") || "（沒有記錄）",
  }));

  // 匯率讀不到時 fxRate 是備用值，換算出來的台幣不能當真，寧可不顯示。
  const fx = isLoadFailed(features) ? null : features.fxRate;
  const shownFeatures = splitTop(features.rows, SHOWN_FEATURES);
  const featureTable = (list: FeatureUsageRow[], label: string) => (
    <FeatureTable rows={list} label={label} fx={fx} hrefFor={(tag) => requestsHref(params, { ...filters, tag, page: 1 })} />
  );

  return (
    <>
      <HashTarget />
      <section className="block tight usage-anchor" id="request-log">
        {range.invalid ? <Notice tone="warn" className="usage-below">{range.invalid}。</Notice> : null}
        <div className="panel">
          <div className="usage-head req-head">
            <h2 className="panel-title">逐筆紀錄</h2>
            {onYesterday ? (
              <ButtonLink size="sm" href={requestsHref({}, { ...query, page: 1 })}>回到本月</ButtonLink>
            ) : (
              <ButtonLink size="sm" href={requestsHref({ from: yesterday, to: yesterday }, { ...query, page: 1 })}>
                只看昨天
              </ButtonLink>
            )}
            <p>
              {range.fromDay} 至 {range.toDay}，台北時間。只記用量，不記對話內容。
              <a href="#by-feature">看每個功能的合計</a>
            </p>
          </div>

          <RequestFilter
            key={requestsHref(params, query)}
            range={{ range: params.range, from: params.from, to: params.to }}
            query={query}
            apps={apps}
            tags={tagOptions}
            filtered={filtered}
          />

          {logFailed ? (
            <DataState kind="error" what="請求紀錄" />
          ) : log.total === 0 ? (
            filtered ? (
              <DataState kind="empty" title="沒有符合篩選的請求" link={{ href: requestsHref(params, { sort: filters.sort }), label: "清除篩選" }}>
                這段期間沒有同時符合這幾個條件的紀錄。放寬條件，或用上方的日期選單換一段期間。
              </DataState>
            ) : (
              <DataState kind="empty" title="這段期間沒有任何請求" link={{ href: "/apps", label: "到「軟體」看金鑰有沒有接好" }}>
                軟體用自己的金鑰呼叫模型之後，每一次都會記在這裡。也可以用上方的日期選單換一段期間。
              </DataState>
            )
          ) : rows.length === 0 ? (
            <DataState
              kind="empty"
              title={`沒有第 ${win.page} 頁`}
              link={{ href: requestsHref(params, { ...filters, page: 1 }), label: "回到第 1 頁" }}
            >
              {`符合條件的紀錄共 ${log.total.toLocaleString("en-US")} 筆，只有 ${totalPages} 頁。`}
            </DataState>
          ) : (
            <>
              <RequestTable rows={rows} sort={filters.sort} />
              <nav className="req-pager" aria-label="分頁">
                <span>
                  第 {firstNo.toLocaleString("en-US")} 至 {lastNo.toLocaleString("en-US")} 筆，共{" "}
                  {log.total.toLocaleString("en-US")} 筆（第 {win.page}／{totalPages} 頁）
                </span>
                {win.page > 1 ? (
                  <ButtonLink size="sm" href={requestsHref(params, { ...filters, page: win.page - 1 })}>上一頁</ButtonLink>
                ) : null}
                {win.page < totalPages ? (
                  <ButtonLink size="sm" href={requestsHref(params, { ...filters, page: win.page + 1 })}>下一頁</ButtonLink>
                ) : null}
              </nav>
            </>
          )}
        </div>
      </section>

      <section className="block tight usage-anchor" id="by-feature">
        <div className="panel">
          <div className="usage-head">
            <h2 className="panel-title">每個功能的合計</h2>
            <p>整段期間加起來的數字，不受上面的篩選影響。點功能名稱，上面就只列它的紀錄。</p>
          </div>
          {features.error !== null ? (
            <DataState kind="error" what="功能合計" />
          ) : features.rows.length === 0 ? (
            <DataState kind="empty" title="這段期間沒有任何請求">
              有請求之後，這裡會把同一個功能的花費加在一起。
            </DataState>
          ) : (
            <>
              {fx === null ? <Notice tone="warn" className="usage-below">匯率讀不到，先只顯示美金。</Notice> : null}
              {featureTable(shownFeatures.top, "每個功能的合計")}
              {shownFeatures.rest.length > 0 ? (
                <div className="usage-gap">
                  <Disclosure title={`其餘 ${shownFeatures.rest.length} 個功能`} hint="依花費由高到低">
                    {featureTable(shownFeatures.rest, "每個功能的合計（其餘）")}
                  </Disclosure>
                </div>
              ) : null}
              <p className="usage-note">
                功能名稱是軟體送請求時自己標的。同一次請求標了兩個功能時，兩邊各算一次，所以加起來會比實際多。
              </p>
            </>
          )}
        </div>
      </section>
    </>
  );
}

function FeatureTable({
  rows,
  label,
  fx,
  hrefFor,
}: {
  rows: FeatureUsageRow[];
  label: string;
  fx: number | null;
  hrefFor: (tag: string) => string;
}) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger usage-table">
        <thead>
          <tr>
            <th>功能</th>
            <th>最後一次</th>
            <th className="usage-num">次數</th>
            <th className="usage-num">輸入／輸出 token</th>
            <th className="usage-num">花費（實際計費）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.feature} className={f.failures > 0 ? "row-flagged" : undefined}>
              <td>
                <strong>
                  {f.tagged ? (
                    <Link className="req-link" href={hrefFor(f.feature)}>{f.feature.replace(/^feature:/, "")}</Link>
                  ) : (
                    "沒有標功能的請求"
                  )}
                </strong>
                <small>{f.apps.join("、")}</small>
              </td>
              <td data-label="最後一次" className="t-date">{formatTaipei(f.lastAt, true)}</td>
              <td className="usage-num" data-label="次數">
                <span>
                  {f.calls.toLocaleString("en-US")}
                  <small>失敗 {f.failures.toLocaleString("en-US")}</small>
                </span>
              </td>
              <td className="usage-num" data-label="輸入／輸出 token">
                {tok(f.promptTokens)}／{tok(f.completionTokens)}
              </td>
              <td className="usage-num" data-label="花費（實際計費）">
                <span>
                  {usdText(f.spendUsd)}
                  {fx !== null ? <small>約 {twdText(f.spendUsd * fx)}</small> : null}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
