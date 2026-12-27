import { Fragment } from "react";
import { DataState, Notice } from "@/components/ui";
import { FoldRow, GroupRow } from "@/app/(app)/keys/FoldRow";
import ModelSearch from "@/app/(app)/keys/ModelSearch";
import { PRICING_TEXT, type ModelCatalog, type ModelCatalogRow } from "@/lib/model-catalog";
import { KIND_HINT } from "@/lib/model-kind";
import { backendState, type ModelBackend, type ModelFact } from "@/lib/keys-view";
import { priceView } from "@/lib/keys-price";

/**
 * 「模型」表：軟體填的名稱實際是哪個模型、誰付錢、單價多少、現在打不打得通。
 * 樣式在 app/(app)/keys/keys.css；「換掉」「改單價」由金鑰頁傳進來。
 *
 * 「最近 7 天」是實際呼叫結果，不是設定檔的宣告：設定檔寫了不代表打得通。
 */
type Group = ModelCatalog["groups"][number];
type Actions = (name: string) => React.ReactNode;

/** 搜尋時比對的文字：軟體填的名稱，加上實際模型。 */
const searchText = (r: ModelCatalogRow, fact: ModelFact | undefined) =>
  [r.name, r.backend, ...(fact?.backends.map((b) => b.backendModel) ?? [])].join(" ");

function callsText(r: ModelCatalogRow): { text: string; bad: boolean } {
  if (r.isWildcard) return { text: "—", bad: false };
  if (!r.calls) return { text: "讀取失敗", bad: true };
  const { ok, fail } = r.calls;
  if (ok === 0 && fail === 0) return { text: "沒有人用", bad: false };
  if (ok === 0) return { text: `全部失敗（${fail} 次）`, bad: true };
  if (fail === 0) return { text: `成功 ${ok.toLocaleString("en-US")} 次`, bad: false };
  return { text: `成功 ${ok.toLocaleString("en-US")}、失敗 ${fail.toLocaleString("en-US")}`, bad: fail > ok };
}

function State({ backend }: { backend: ModelBackend }) {
  const s = backendState(backend);
  return (
    <>
      <span className={`keys-${s.tone}`}>{s.label}</span>
      {s.date ? (
        <small>
          <span className="keys-date">{s.date}</span> 停用（{s.dateFrom}）
        </small>
      ) : null}
      {s.detail ? <small>{s.detail}</small> : null}
    </>
  );
}

function Price({ fact, gatewayDown }: { fact: ModelFact | undefined; gatewayDown: boolean }) {
  if (!fact) return <span className="keys-muted">{gatewayDown ? "問不到閘道" : "—"}</span>;
  const p = priceView(fact.deployment);
  if (p.kind === "unknown") return <span className="keys-muted">問不到閘道</span>;
  if (p.kind === "subscription") return <span className="keys-muted">不照 token 計費</span>;
  if (p.kind === "zero") return <span className="keys-bad">沒有單價，花費會記成 0</span>;
  return (
    <>
      <span className="keys-date">輸入 US${p.input}</span>
      <br />{" "}
      <span className="keys-date">
        輸出 US${p.output}
        <span className="keys-muted">{p.custom ? "（自己填）" : "（內建）"}</span>
      </span>
    </>
  );
}

type TableProps = { groups: Group[]; facts: Map<string, ModelFact>; actions: Actions; gatewayDown: boolean; label: string };

function ModelTable({ groups, facts, actions, gatewayDown, label }: TableProps) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="ledger keys-table keys-models">
        <thead>
          <tr>
            <th>模型名稱</th>
            <th>實際模型</th>
            <th>誰付錢</th>
            <th>單價（每百萬 token）</th>
            <th>狀態</th>
            <th>最近 7 天</th>
            <th>
              <span className="ui-sr">操作</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.kind}>
              <GroupRow items={g.rows.map((r) => searchText(r, facts.get(r.name)))}>
                <td colSpan={7}>
                  <strong>{g.kind}</strong>
                  {KIND_HINT[g.kind]}
                </td>
              </GroupRow>
              {g.rows.map((r) => {
                const c = callsText(r);
                const fact = facts.get(r.name);
                const isBridge = r.provider === "訂閱橋接";
                const judged = !isBridge && !r.isWildcard;
                // 手機上預設收進「詳細」；有問題的那一格留在外面。
                const noPrice = judged && fact && priceView(fact.deployment).kind === "zero";
                const troubled = r.noKey || (judged && fact?.backends.some((b) => backendState(b).todo));
                return (
                  <FoldRow key={r.name} name={r.name} search={searchText(r, fact)}>
                    <td className="t-name">
                      <code>{r.name}</code>
                      {r.sameAs.length > 0 ? <small className="keys-fold">和 {r.sameAs.join("、")} 完全相同</small> : null}
                      {r.isWildcard ? <small className="keys-fold">名稱符合這個樣式、這張表又沒列出的，都走這一條</small> : null}
                    </td>
                    <td data-label="實際模型" className="keys-lead">
                      {isBridge ? (
                        <span className="keys-muted">由訂閱帳號決定</span>
                      ) : fact && fact.backends.length > 1 ? (
                        fact.backends.map((b) => (
                          <Fragment key={b.backendModel}>
                            <code>{b.backendModel}</code>
                            <br />
                          </Fragment>
                        ))
                      ) : (
                        <code>{r.backend}</code>
                      )}
                    </td>
                    <td data-label="誰付錢" className="keys-lead">
                      <span className={`keys-pay-${r.pricing}`}>{PRICING_TEXT[r.pricing]}</span>
                      <small>
                        {r.provider.startsWith("Google ") ? <span className="keys-fold">Google </span> : null}
                        {r.provider.replace(/^Google /, "")}
                        <span className="keys-fold">，{r.account}</span>
                      </small>
                    </td>
                    <td data-label="每百萬 token" className={noPrice ? undefined : "keys-fold"}>
                      {isBridge ? (
                        <span className="keys-muted">不照 token 計費</span>
                      ) : r.isWildcard ? (
                        <span className="keys-muted">看實際模型</span>
                      ) : (
                        <Price fact={fact} gatewayDown={gatewayDown} />
                      )}
                    </td>
                    <td data-label="狀態" className={troubled ? undefined : "keys-fold"}>
                      {r.noKey ? (
                        <>
                          <span className="keys-warn">不能用</span>
                          <small>還沒填金鑰</small>
                        </>
                      ) : r.isWildcard ? (
                        <span className="keys-muted">萬用規則，不判斷</span>
                      ) : fact && !isBridge ? (
                        fact.backends.map((b) => <State key={b.backendModel} backend={b} />)
                      ) : (
                        <span className="keys-muted">{gatewayDown && !isBridge ? "看不出來" : "不判斷"}</span>
                      )}
                    </td>
                    <td data-label="最近 7 天" className={c.bad ? "keys-bad" : "keys-fold"}>
                      <span className="keys-date">{c.text}</span>
                    </td>
                    <td className="keys-act keys-fold">{actions(r.name)}</td>
                  </FoldRow>
                );
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ModelCatalogPanel({
  catalog,
  facts,
  actions,
  fetchedAt,
  gatewayDown,
  disabled,
}: {
  catalog: ModelCatalog;
  facts: Map<string, ModelFact>;
  /** 每一列右邊的按鈕。不能換、不能改單價的名稱回傳 null。 */
  actions: Actions;
  /** 供應商模型清單的更新時間。null＝還沒抓到。 */
  fetchedAt: string | null;
  gatewayDown: boolean;
  /** 已停用的模型清單。沒有就不傳。 */
  disabled?: React.ReactNode;
}) {
  const subscription = catalog.groups.filter((g) => g.kind === "訂閱");
  const main = catalog.groups.filter((g) => g.kind !== "訂閱");
  const items = (groups: Group[]) => groups.flatMap((g) => g.rows.map((r) => searchText(r, facts.get(r.name))));
  // 還沒填金鑰的本來就沒在用，不列進要處理的。
  const noKey = new Set(catalog.rows.filter((r) => r.noKey).map((r) => r.name));
  const todo = [...facts.values()]
    .filter((f) => !noKey.has(f.modelName))
    .flatMap((f) =>
      f.backends.map((b) => ({ name: f.modelName, backend: b, state: backendState(b) })).filter((t) => t.state.todo)
    );

  return (
    <section className="block tight" id="models">
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">模型</h2>
          <span className="keys-hint">
            軟體填的名稱，實際是哪個模型、誰付錢。
            {fetchedAt ? `供應商清單更新於 ${fetchedAt}` : "供應商的模型清單還沒抓到，暫時看不出停用日"}
          </span>
        </div>

        {catalog.error || catalog.rows.length === 0 ? (
          <DataState kind="error" title="讀不到閘道的設定檔，列不出模型" />
        ) : (
          <>
            {todo.length > 0 ? (
              <Notice tone="warn" title={`${todo.length} 個模型要處理`} className="keys-todo">
                <ul>
                  {todo.map((t) => (
                    <li key={`${t.name}|${t.backend.backendModel}`}>
                      <span>
                        <code>{t.name}</code>（{t.backend.backendModel}）
                        {t.state.date ? (
                          <>
                            <span className="keys-date">{t.state.date}</span> 停用，{t.state.dateFrom}
                          </>
                        ) : (
                          t.state.label
                        )}
                      </span>
                      <span className="keys-todo-act">{actions(t.name)}</span>
                    </li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            <ModelSearch
              mainItems={items(main)}
              subItems={items(subscription)}
              main={<ModelTable groups={main} facts={facts} actions={actions} gatewayDown={gatewayDown} label="模型" />}
              subscription={
                <ModelTable groups={subscription} facts={facts} actions={actions} gatewayDown={gatewayDown} label="訂閱的模型名稱" />
              }
            />
            <p className="keys-hint keys-gap">
              停用日大多是拿同名模型比對來的，不是原廠公告；沒有日期不代表不會停用。模型名稱不能改，軟體已經在用。
            </p>
            {disabled}
          </>
        )}
      </div>
    </section>
  );
}
