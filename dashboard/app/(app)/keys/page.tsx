import Link from "next/link";
import {
  getKeyInventory,
  applyActualKeyCounts,
  listQuotaCandidates,
  type UpstreamKeyRow,
  type PricingType,
} from "@/lib/keys";
import { listAppKeyStates, listQuotaPools } from "@/lib/db";
import { canTest } from "@/lib/key-test";
import { appsUsing, wildcardFor } from "@/lib/keys-disabled";
import { isLoadFailed } from "@/lib/load-state";
import { getModelCatalog } from "@/lib/model-catalog";
import { formatTokens, formatTaipei, sinceNow } from "@/lib/format";
import { isLocalMode, LOCAL_KEY_NOTICE, LOCAL_KEY_STEPS, LOCAL_REMOVE_KEY_STEPS } from "@/lib/mode";
import { isPlaceholderTail } from "@/lib/placeholder-pool";
import { candidatesFor, keyExpiry, keyState, lastKeyModels, modelFacts, onlySlotReason, usageState, type KeyExpiry } from "@/lib/keys-view";
import {
  readUpstreamModels,
  catalogFor,
  catalogId,
  groupModels,
  isExpiringSoon,
  unusedModels,
  STAGE_LABEL,
  type ModelMeta,
  type UpstreamModels,
} from "@/lib/upstream-models";
import ModelCatalogPanel from "@/components/ModelCatalogPanel";
import { ButtonLink, DataState, Disclosure, Notice, PageHead } from "@/components/ui";
import QuotaPoolsClient from "./QuotaPoolsClient";
import AddUpstreamKeyClient from "./AddUpstreamKeyClient";
import RemoveUpstreamKeyClient from "./RemoveUpstreamKeyClient";
import RetargetModelClient from "./RetargetModelClient";
import PriceModelClient from "./PriceModelClient";
import QueueStatus from "./QueueStatus";
import TestKeyClient from "./TestKeyClient";
import { DisableModelClient, EnableModelClient } from "./ToggleModelClient";
import { FoldRow } from "./FoldRow";
import "./keys.css";

export const metadata = { title: "金鑰與模型 · AI CostScale" };
export const dynamic = "force-dynamic";

/**
 * 這一頁只管供應商那一側的金鑰，發給軟體的金鑰在 /apps。
 *
 * 金鑰內容不經瀏覽器，一個位元組都不。這裡出現的是環境變數的「名字」與尾 4 碼，
 * 那不是機密，而且它才是更換時真正要找的東西。
 */

const PRICING_LABEL: Record<PricingType, string> = {
  free: "免費",
  payg: "隨用隨付",
  subscription: "訂閱",
  unknown: "未標示",
};

/** 閘道沒有反應或沒有載入新設定時要執行的那一行。 */
function RestartGateway() {
  return (
    <>
      {isLocalMode()
        ? "打開終端機（Windows 用 PowerShell），切到放這個專案的資料夾"
        : "登入安裝這套系統的主機，進到安裝資料夾（裡面有 docker-compose.yml）"}
      ，執行 <code>docker compose restart litellm</code>
    </>
  );
}

/** 裝在自己電腦上的版本：不能在網頁上加、移除金鑰或改模型，列出改用設定工具的步驟。 */
function LocalKeys() {
  return (
    <section className="block tight" id="local-keys">
      <div className="panel keys-local">
        <h2 className="panel-title">怎麼新增或移除金鑰</h2>
        <p>{LOCAL_KEY_NOTICE}</p>
        <h3>新增一把金鑰</h3>
        <ol>
          {LOCAL_KEY_STEPS.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        <h3>移除一把金鑰</h3>
        <ol>
          {LOCAL_REMOVE_KEY_STEPS.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        <p>要改模型或單價，直接編輯資料夾裡的 litellm-config.yaml，存檔後執行 docker compose restart litellm。</p>
      </div>
    </section>
  );
}

/** 後端 API 收得下的模型名稱；萬用規則不能從畫面改。 */
const EDITABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/;

function ModelNames({ names }: { names: string[] }) {
  if (names.length <= 4) return <>{names.join("、")}</>;
  return (
    <>
      {names.slice(0, 4).join("、")}
      <details className="keys-more">
        <summary>還有 {names.length - 4} 個</summary>
        {names.slice(4).join("、")}
      </details>
    </>
  );
}

function Expiry({ e }: { e: KeyExpiry }) {
  if (!e.known) return <span className="keys-muted">還沒檢查</span>;
  return (
    <>
      {e.gone.length > 0 ? <span className="keys-bad">{e.gone.length} 個模型已下架</span> : null}
      {e.first ? (
        <>
          <span className={`keys-date${e.first.soon ? " keys-bad" : ""}`}>{e.first.date}</span>
          <small>{e.first.modelName}</small>
        </>
      ) : e.gone.length === 0 ? (
        <span className="keys-muted">沒有停用日</span>
      ) : null}
    </>
  );
}

function KeyTable({
  rows,
  upstream,
  gatewayDown,
  usageUnknown,
  label,
}: {
  rows: UpstreamKeyRow[];
  upstream: UpstreamModels;
  gatewayDown: boolean;
  usageUnknown: boolean;
  label: string;
}) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger keys-table keys-list">
        <thead>
          <tr>
            <th>金鑰</th>
            <th>狀態</th>
            <th>模型停用日</th>
            <th>用在哪些模型</th>
            <th>今天</th>
            <th>最近成功</th>
            <th>
              <span className="ui-sr">操作</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => {
            const models = [...new Set(k.deployments.map((d) => d.modelName))];
            const lastOf = lastKeyModels(rows, k);
            // 看不到用量時數字全是 0，不能當真。還沒填的那一格沒有用量可看，不是看不出來。
            const usage = usageState(k, { gatewayDown, usageUnknown });
            const noUsage =
              usage === "failed" ? (
                <span className="keys-bad">讀不到</span>
              ) : usage === "unmatched" ? (
                <span className="keys-muted">看不出來</span>
              ) : usage === "unfilled" ? (
                <span className="keys-muted">—</span>
              ) : null;
            const blocked = isLocalMode()
              ? { reason: LOCAL_KEY_NOTICE, link: { href: "#local-keys", label: "看怎麼移除" } }
              : k.kind === "service-account"
                ? {
                    reason: "這是 Google Cloud 的憑證檔，不是金鑰，不能在這裡移除。想換另一個帳號付費，照說明在主機上改。",
                    link: { href: "/manual#vertex-switch", label: "看怎麼換帳號" },
                  }
                : lastOf.length === 0
                  ? null
                  : k.kind === "bridge"
                    ? {
                        reason: `${lastOf.join("、")} 只靠這一個憑證，移除之後，用到它們的軟體會立刻失敗。要更換通行碼，照說明在主機上改。`,
                        link: { href: "/manual#env-gateway", label: "看怎麼更換" },
                      }
                    : usage === "unfilled"
                      ? {
                          reason: onlySlotReason(lastOf),
                          link: lastOf.some((n) => n.includes("*")) ? { href: "/manual#remove-key", label: "看怎麼拿掉萬用規則" } : undefined,
                        }
                      : {
                          reason: `${lastOf.join("、")} 只剩這一把金鑰。移除之後，模型會從閘道消失，用到它的軟體會立刻失敗。請先按「新增供應商金鑰」補一把到同一個模型名稱，再回來移除。`,
                        };
            const state = keyState(k, catalogFor(upstream, k.envName), { gatewayDown, usageUnknown });
            // 手機上預設收進「詳細」；有停用日、有模型下架、讀不到用量時留在外面。
            const expiry = keyExpiry(k, upstream);
            const showExpiry = expiry.first !== null || expiry.gone.length > 0;
            const showUsage = usage === "failed";
            return (
              <FoldRow key={k.envName} name={k.envName}>
                <td className="t-name">
                  <code>{k.envName}</code>
                  {k.tail && !isPlaceholderTail(k.tail) ? <code className="key-tail keys-fold">…{k.tail}</code> : null}
                  <small>
                    {k.provider}
                    <span className={`keys-pay-${k.pricing}`}>〔{PRICING_LABEL[k.pricing]}〕</span>
                    {k.slot ? <span className="keys-date keys-fold">第 {k.slot}／{k.poolSize} 把</span> : null}
                  </small>
                </td>
                <td data-label="狀態" className="keys-lead">
                  <span className={`keys-${state.tone}`}>{state.label}</span>
                  {state.detail ? <small className="keys-fold">{state.detail}</small> : null}
                </td>
                <td data-label="模型停用日" className={showExpiry ? undefined : "keys-fold"}>
                  <Expiry e={expiry} />
                </td>
                <td data-label="用在哪些模型" className="keys-fold">
                  <ModelNames names={models} />
                </td>
                <td data-label="今天" className={showUsage ? undefined : "keys-fold"}>
                  {noUsage ? (
                    noUsage
                  ) : (
                    <>
                      <span className="keys-date">{k.usage.todayCalls.toLocaleString("zh-TW")} 次</span>
                      <small className="keys-date">{formatTokens(k.usage.todayTokens)} token</small>
                    </>
                  )}
                </td>
                <td data-label="最近成功" className="keys-fold">
                  {noUsage ? (
                    noUsage
                  ) : k.usage.lastSuccessAt ? (
                    <>
                      {sinceNow(k.usage.lastSuccessAt)}
                      <small className="keys-date">{formatTaipei(k.usage.lastSuccessAt)}</small>
                    </>
                  ) : (
                    <>
                      <span className="keys-muted">從未成功</span>
                      <small>
                        {k.usage.lastFailureAt ? (
                          <>
                            最近失敗 <span className="keys-date">{formatTaipei(k.usage.lastFailureAt)}</span>
                          </>
                        ) : (
                          "也沒有失敗紀錄"
                        )}
                      </small>
                    </>
                  )}
                </td>
                <td className="keys-act keys-fold">
                  {k.kind === "provider" && usage !== "unfilled" ? (
                    <TestKeyClient
                      envName={k.envName}
                      modelNames={[...new Set(k.deployments.filter(canTest).map((d) => d.modelName))]}
                    />
                  ) : null}
                  <RemoveUpstreamKeyClient
                    envName={k.envName}
                    tail={usage === "unfilled" ? null : k.tail}
                    modelNames={models}
                    blocked={blocked}
                    usage={usage}
                  />
                </td>
              </FoldRow>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ModelPill({ m, used }: { m: ModelMeta; used: boolean }) {
  const notes = [used ? "使用中" : null, ...m.tags, STAGE_LABEL[m.stage] ?? null].filter(Boolean);
  return (
    <li className={used ? "keys-used" : undefined} title={m.label || undefined}>
      <code>{m.id}</code>
      {notes.length > 0 ? <small>{notes.join("、")}</small> : null}
      {m.expires ? (
        <small className={`keys-date${isExpiringSoon(m.expires) ? " keys-bad" : ""}`}>{m.expires} 停用</small>
      ) : null}
    </li>
  );
}

/** 每把金鑰在供應商那邊現在能用的模型。失效的金鑰不列，它的狀態在上面的清單。 */
function AvailableModels({ rows, data }: { rows: UpstreamKeyRow[]; data: UpstreamModels }) {
  const shown = rows.flatMap((row) => {
    const entry = catalogFor(data, row.envName);
    return entry?.ok ? [{ row, entry }] : [];
  });
  const waiting = rows.filter((row) => !catalogFor(data, row.envName));
  return (
    <>
      {shown.map(({ row, entry }) => {
        const groups = groupModels(data, entry, entry.models);
        const used = new Set(row.deployments.map((d) => catalogId(d.backendModel)));
        return (
          <Disclosure
            key={row.envName}
            title={row.envName}
            hint={`${entry.count} 個，其中 ${unusedModels(entry, row.deployments).length} 個還沒開給軟體用（${groups
              .map((g) => `${g.group} ${g.items.length}`)
              .join("、")}）`}
          >
            {groups.map((g) => (
              <div key={g.group}>
                <strong className="keys-hint">
                  {g.group} {g.items.length}
                </strong>
                <ul className="keys-avail">
                  {g.items.slice(0, 24).map((m) => (
                    <ModelPill key={m.id} m={m} used={used.has(m.id)} />
                  ))}
                  {g.items.length > 24 ? <li>等 {g.items.length} 個</li> : null}
                </ul>
              </div>
            ))}
          </Disclosure>
        );
      })}
      {waiting.length > 0 ? (
        <p className="keys-hint">
          還沒有清單：{waiting.map((r) => r.envName).join("、")}。
          {isLocalMode()
            ? "裝在自己電腦上的版本沒有抓取模型清單的排程，這裡會維持空白，不影響呼叫。"
            : "清單每 6 小時自動更新一次，晚一點再回來看。"}
        </p>
      ) : null}
    </>
  );
}

export default async function KeysPage() {
  const [inv, poolsRaw, upstreamModels, catalog, quotaCandidates, appKeys] = await Promise.all([
    getKeyInventory(),
    listQuotaPools(),
    // 主機端定時抓好的清單。讀不到不影響這一頁的其他內容。
    readUpstreamModels(),
    getModelCatalog(),
    listQuotaCandidates(),
    listAppKeyStates(),
  ]);
  // 改金鑰與模型都要排進佇列、由主機上的排程套用；裝在自己電腦上沒有那支排程，按鈕一律不出現。
  const local = isLocalMode();
  const poolsFailed = isLoadFailed(poolsRaw);
  // 把數跟著閘道設定走，不用手填值
  const pools = applyActualKeyCounts(poolsRaw, inv);
  const usageUnknown = inv.usageFailed;
  const gatewayDown = inv.gatewayError !== null;

  const providerKeys = inv.keys.filter((k) => k.kind === "provider");
  const otherCreds = inv.keys.filter((k) => k.kind !== "provider");
  // 還沒填的欄位（範本佔位值）不算一把金鑰。
  const filledKeys = providerKeys.filter((k) => !isPlaceholderTail(k.tail));
  const providers = [...new Set(filledKeys.map((k) => k.provider))];
  const emptySlots = providerKeys.length - filledKeys.length;
  const freeKeys = filledKeys.filter((k) => k.pricing === "free").length;
  const neverUsed = filledKeys.filter(
    (k) => usageState(k, { gatewayDown, usageUnknown }) === "known" && !k.usage.lastSuccessAt
  ).length;
  const fetchedAt = upstreamModels.fetchedAt ? formatTaipei(upstreamModels.fetchedAt, true) : null;

  const facts = modelFacts(inv.keys, upstreamModels);
  const bridgeNames = new Set(otherCreds.filter((k) => k.kind === "bridge").flatMap((k) => k.deployments.map((d) => d.modelName)));
  const wildcards = catalog.rows.filter((r) => r.isWildcard).map((r) => r.name);
  const callsOf = new Map(catalog.rows.map((r) => [r.name, r.calls ? r.calls.ok + r.calls.fail : null]));
  const pooled = new Set(poolsRaw.map((p) => p.model_name));
  const modelActions = (name: string) => {
    const fact = facts.get(name);
    if (local || !fact || bridgeNames.has(name) || !EDITABLE_NAME.test(name)) return null;
    const { deployment: d, backends } = fact;
    return (
      <>
        <RetargetModelClient
          modelName={name}
          currentBackend={backends[0].backendModel}
          currentGroup={backends[0].meta?.group ?? null}
          candidates={candidatesFor(upstreamModels, fact)}
          noChoice={fetchedAt === null ? "no-list" : fact.entry === null ? "no-key-list" : "only-one"}
        />
        <PriceModelClient
          modelName={name}
          inputPerMTok={d.inputPerMTok}
          outputPerMTok={d.outputPerMTok}
          effInputPerMTok={d.effInputPerMTok}
          effOutputPerMTok={d.effOutputPerMTok}
          pricing={d.pricing}
        />
        <DisableModelClient
          modelName={name}
          apps={isLoadFailed(appKeys) ? null : appsUsing(appKeys, name)}
          calls={callsOf.get(name) ?? null}
          wildcard={wildcardFor(name, wildcards)}
        />
      </>
    );
  };

  // 每個模型名稱帶著「目前掛在它底下的代號」送給前端，前端才推得出下一把該叫什麼。
  // 代號連沒填的格子也要帶（不能重複取名），把數另外算，只算有填的。
  const addOptions = new Map<
    string,
    { modelName: string; backendModel: string; provider: string; pricing: string; envNames: string[]; keyCount: number }
  >();
  for (const k of providerKeys) {
    for (const d of k.deployments) {
      const cur = addOptions.get(d.modelName) ?? {
        modelName: d.modelName,
        backendModel: d.backendModel,
        provider: k.provider,
        pricing: k.pricing,
        envNames: [],
        keyCount: 0,
      };
      addOptions.set(d.modelName, cur);
      if (cur.envNames.includes(k.envName)) continue;
      cur.envNames.push(k.envName);
      if (!isPlaceholderTail(k.tail)) cur.keyCount += 1;
    }
  }

  return (
    <>
      <PageHead
        title="金鑰與模型"
        desc="供應商給的金鑰放在這裡，軟體透過它們使用模型。"
        help="keys"
        actions={
          local ? (
            <ButtonLink variant="primary" href="#local-keys">
              怎麼新增金鑰
            </ButtonLink>
          ) : (
          <AddUpstreamKeyClient
            usedEnvNames={[...new Set([...providerKeys.map((k) => k.envName), ...inv.disabledModels.flatMap((m) => m.envNames)])]}
            /* 只送挑選時要看的欄位，不送整份型錄。 */
            catalogs={Object.fromEntries(
              ["gemini", "groq", "openrouter", "openai", "anthropic"].map((prov) => [
                prov,
                (upstreamModels.providers[prov]?.models ?? []).slice(0, 500).map((id) => {
                  const m = upstreamModels.providers[prov]?.meta?.[id];
                  return { id, group: m?.group ?? "其他", stage: m?.stage ?? "", expires: m?.expires ?? "" };
                }),
              ])
            )}
            options={[...addOptions.values()].sort((a, b) => a.modelName.localeCompare(b.modelName))}
          />
          )
        }
      />

      <section className="block">
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">供應商金鑰</h2>
            {inv.configError ? null : (
              <span className="keys-hint">
                {filledKeys.length} 把，{providers.length} 家供應商{providers.length > 0 ? `（${providers.join("、")}）` : ""}
                ，免費額度 {freeKeys} 把{emptySlots > 0 ? `，另有 ${emptySlots} 個欄位還沒填` : ""}
                {usageUnknown ? "，用量讀不到" : neverUsed > 0 ? `，${neverUsed} 把從沒成功用過` : ""}。
                <span className="keys-date">{formatTaipei(inv.checkedAt, true)}</span> 檢查。
                <a className="keys-jump" href="#models">
                  跳到模型
                </a>
              </span>
            )}
          </div>

          {gatewayDown ? (
            <Notice tone="error" title="連不上閘道" className="keys-notice">
              下面的清單照設定列出，但看不出金鑰有沒有生效，也看不到單價。剛改過金鑰或模型的話，閘道正在重新啟動，等兩分鐘再重新整理。一直連不上：<RestartGateway />，再等兩分鐘。還是一樣，看
              <Link href="/manual#keys-errors">這一頁的錯誤訊息</Link>。
              <details className="keys-more">
                <summary>詳細原因</summary>
                {inv.gatewayError}
              </details>
            </Notice>
          ) : inv.unloaded > 0 ? (
            <Notice tone="warn" title={`${inv.unloaded} 個模型設定還沒生效`} className="keys-notice">
              設定已經改了，但閘道還沒重新載入。剛改過的話等兩分鐘再重新整理。一直沒生效：<RestartGateway />
              。如果是自己改 .env 填的金鑰，這一行讀不到新的內容，要改照
              <Link href="/manual#env-gateway">連閘道也要一起更新</Link>做。重新啟動期間，經過閘道的軟體都會請求失敗，請避開尖峰時段。做法看
              <Link href="/manual#keys-errors">這一頁的錯誤訊息</Link>。
            </Notice>
          ) : null}
          {usageUnknown && !inv.configError ? (
            <Notice tone="error" title="讀不到金鑰的用量" className="keys-notice">
              這不代表金鑰沒有人在用。看得到用量之前，請先不要移除任何金鑰。過一分鐘重新整理這一頁；一直讀不到，看
              <Link href="/manual#load-failed">畫面上寫「暫時讀不到」</Link>。
            </Notice>
          ) : null}

          {inv.configError ? (
            <DataState
              kind="error"
              title="讀不到閘道的設定檔，列不出供應商金鑰"
              link={{ href: "/manual#keys-errors", label: "看怎麼檢查" }}
            >
              {`原因：${inv.configError}重新載入還是一樣，照說明到主機上檢查。`}
            </DataState>
          ) : providerKeys.length === 0 ? (
            <DataState kind="empty" title="還沒有任何供應商金鑰">
              要先有一把供應商的金鑰，軟體才能使用模型。
              {local ? "做法在下面的「怎麼新增或移除金鑰」。" : "按右上角的「新增供應商金鑰」，貼上金鑰就完成。"}
            </DataState>
          ) : (
            <KeyTable
              rows={providerKeys}
              upstream={upstreamModels}
              gatewayDown={gatewayDown}
              usageUnknown={usageUnknown}
              label="供應商金鑰清單"
            />
          )}
          {inv.configError ? null : (
            <p className="keys-hint keys-gap">
              {inv.tailsFailed
                ? "名稱是金鑰的代號。現在讀不到金鑰結尾的 4 碼，沒辦法和供應商後台對照，也分不出哪些欄位還沒填。"
                : "名稱是金鑰的代號，後面 4 碼是金鑰結尾，用來和供應商後台對照。"}
              金鑰內容不會顯示在畫面上。
            </p>
          )}
          {local ? null : <QueueStatus />}
        </div>
      </section>
      {local ? <LocalKeys /> : null}

      <ModelCatalogPanel
        catalog={catalog}
        facts={facts}
        actions={modelActions}
        fetchedAt={fetchedAt}
        gatewayDown={gatewayDown}
        disabled={
          inv.disabledModels.length > 0 ? (
            <Disclosure title="已停用的模型" hint={`${inv.disabledModels.length} 個，設定還留著，可以再啟用`}>
              <ul className="keys-off">
                {inv.disabledModels.map((m) => (
                  <li key={m.modelName}>
                    <span>
                      <code>{m.modelName}</code>
                      <small>
                        {m.backends.join("、")}
                        {m.envNames.length > 0 ? `，用 ${m.envNames.join("、")}` : ""}
                      </small>
                    </span>
                    {local ? null : <EnableModelClient modelName={m.modelName} />}
                  </li>
                ))}
              </ul>
            </Disclosure>
          ) : null
        }
      />

      <section className="block tight" id="free-quota">
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">免費額度</h2>
            <span className="keys-hint">今天經過閘道用掉的量，是本地估算，不等於供應商後台的剩餘量</span>
          </div>
          {poolsFailed ? (
            <DataState kind="error" what="免費額度" />
          ) : (
            <QuotaPoolsClient
              initial={JSON.parse(JSON.stringify(pools))}
              candidates={quotaCandidates.items.filter((c) => !pooled.has(c.modelName))}
              configFailed={quotaCandidates.error !== null}
            />
          )}
        </div>
      </section>

      <section className="block tight">
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">進階</h2>
            <span className="keys-hint">平常不用看</span>
          </div>
          <div className="keys-stack">
            <Disclosure title="每把金鑰還能用哪些模型" hint={fetchedAt ? `清單更新於 ${fetchedAt}` : "清單還沒抓到"}>
              <AvailableModels rows={inv.keys} data={upstreamModels} />
            </Disclosure>
            {otherCreds.length > 0 ? (
              <Disclosure title="其他憑證" hint="訂閱與 Google Cloud 用的，不是供應商金鑰">
                <KeyTable
                  rows={otherCreds}
                  upstream={upstreamModels}
                  gatewayDown={gatewayDown}
                  usageUnknown={usageUnknown}
                  label="其他憑證清單"
                />
                <p className="keys-hint">
                  訂閱的連線狀態看<Link href="/usage?view=status">用量明細的通道狀態</Link>，Google Cloud 的花費看{" "}
                  <Link href="/usage/billing">GCP 帳單</Link>。
                </p>
              </Disclosure>
            ) : null}
          </div>
        </div>
      </section>
    </>
  );
}
