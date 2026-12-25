import type { AppLimit } from "@/lib/db";
import { ButtonLink, DataState, Notice } from "@/components/ui";
import { limitState } from "@/lib/apps-view";
import { formatTaipei, formatTwd, formatUsd } from "@/lib/format";

/**
 * 每月硬上限的現況。只看不改：修改要同時動到閘道，入口在「軟體」頁。
 * limits 是 null 代表讀不到。
 */
export default function HardLimitsPanel({
  limits,
  fx,
}: {
  limits: (AppLimit & { name: string })[] | null;
  fx: number | null;
}) {
  const rows = (limits ?? []).map((l) => ({ ...l, state: limitState({ ...l, monthSpendUsd: null }) }));
  const without = rows.filter((r) => r.state.kind === "none");
  const withLimit = rows.flatMap((r) => (r.state.kind === "set" ? [{ ...r, state: r.state }] : []));

  return (
    <section className="block tight" id="hard-limits">
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">每月硬上限</h2>
          <span className="bud-kind bud-kind-stop">到了會擋</span>
          <span className="spacer" />
          <ButtonLink href="/apps" size="sm">
            到「軟體」頁設定上限
          </ButtonLink>
        </div>
        <p className="bud-sub bud-lead">
          軟體花到這個金額，閘道就拒絕它的請求，下個月自動恢復。要修改，請到「軟體」頁點開那個軟體。
        </p>

        {!limits ? (
          <DataState kind="error" what="每月硬上限" />
        ) : rows.length === 0 ? (
          <DataState kind="empty" title="還沒有任何使用中的軟體" link={{ href: "/apps", label: "到「軟體」新增" }}>
            硬上限是跟著軟體設的。請到「軟體」頁，按「新增軟體」。
          </DataState>
        ) : (
          <>
            {withLimit.length > 0 ? (
              <ul className="bud-list">
                {withLimit.map((r) => {
                  const { limit, used, pct, over: reached, drift } = r.state;
                  // 上限沒套用到閘道時，花費到了也不會擋，不能寫成「正在擋下」。
                  const over = reached && !drift;
                  return (
                    <li key={r.appId} className="bud-row">
                      <div className="bud-main">
                        <h3 className="bud-name">{r.name}</h3>
                        <p className={over ? "k-over" : undefined}>
                          {over ? "已達上限，正在擋下請求" : pct === null ? "" : `已用 ${pct.toFixed(1)}%`}
                          {r.budgetResetAt ? `${over || pct !== null ? "，" : ""}${formatTaipei(r.budgetResetAt)} 歸零` : ""}
                        </p>
                      </div>
                      <div className="bud-money">
                        <p className="bud-amt">
                          {used === null ? "已用金額暫時讀不到" : <span className="num">US${formatUsd(used)}</span>} ／{" "}
                          <span className="num">US${formatUsd(limit)}</span>
                        </p>
                        {fx ? <p>上限約 NT${formatTwd(limit * fx)}</p> : null}
                      </div>
                      <div className="rankbar bud-bar" aria-hidden="true">
                        <i className={reached ? "bar-over" : "bar-ok"} style={{ width: `${Math.min(pct ?? 0, 100)}%` }} />
                      </div>
                      {drift ? (
                        <Notice tone="error" className="bud-wide">
                          這個上限沒有套用到閘道，現在不會擋。請到「軟體」頁點開「{r.name}」，按「調整每月硬上限」再儲存一次。
                        </Notice>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {without.length > 0 ? (
              <p className="bud-sub">
                <strong>
                  {withLimit.length > 0 ? `另外 ${without.length} 個軟體` : `${without.length} 個軟體都`}沒有設硬上限
                </strong>
                ，花多少都不會被擋：{without.map((r) => r.name).join("、")}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
