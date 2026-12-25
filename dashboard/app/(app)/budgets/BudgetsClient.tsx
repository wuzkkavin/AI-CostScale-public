"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { BudgetStatus } from "@/lib/db";
import { Button, DataState, Disclosure, Notice, PageHead, useConfirm, useToast } from "@/components/ui";
import {
  budgetName,
  dayText,
  LEVEL_CLASS,
  LEVEL_TEXT,
  mailGap,
  type CheckState,
  type Forecast,
} from "@/lib/budget-view";
import { formatTaipei, formatTwd, formatUsd } from "@/lib/format";
import { addBlockedReason } from "@/lib/subs-budget";
import { sendJson } from "@/lib/subs-send";
import { errorText } from "@/lib/ui-form";
import BudgetDialog from "./BudgetDialog";

export type Budget = BudgetStatus & { forecast: Forecast };

const BAR_CLASS: Record<Budget["level"], string> = {
  ok: "bar-ok",
  warn: "bar-warn",
  critical: "bar-crit",
  over: "bar-over",
};

export default function BudgetsClient({
  budgets,
  spendUnreadable,
  apps,
  autoCheck,
  check,
  mailReady,
  fx,
}: {
  /** null 是讀不到，不是沒有。apps 也一樣。 */
  budgets: Budget[] | null;
  /** 預算讀得到、這個月的花費讀不到：不可以顯示成 0。 */
  spendUnreadable: boolean;
  apps: { id: number; name: string }[] | null;
  /** 主機的定時檢查有沒有啟用；沒啟用就不會寄信。 */
  autoCheck: boolean;
  /** 主機的定時檢查有沒有真的在跑。 */
  check: CheckState;
  mailReady: boolean;
  /** 1 美元換多少台幣（含手續費）；null 是讀不到，台幣就不顯示。 */
  fx: number | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Budget | null>(null);
  /** 剛刪掉的，不等重新讀取就先從畫面拿掉。 */
  const [gone, setGone] = useState<number[]>([]);

  const rows = budgets?.filter((b) => !gone.includes(b.id)) ?? [];
  const hasGlobal = rows.some((b) => b.scope === "global");
  const taken = new Set(rows.map((b) => b.app_id));
  const freeApps = apps?.filter((a) => !taken.has(a.id)) ?? [];

  const gap = mailGap(autoCheck, mailReady);

  /** warning 是「存好了，但讀不回最新清單」，要留在畫面上讓人看到。 */
  function done(text: string, warning?: string | null) {
    if (warning) toast.warn(`${warning}。`);
    else toast.success(text);
    router.refresh();
  }

  async function toggle(b: Budget) {
    try {
      const data = await sendJson<{ warning?: string }>(`/api/budgets/${b.id}`, "PATCH", { enabled: !b.enabled });
      done(b.enabled ? `「${budgetName(b)}」已停用，不會再通知。` : `「${budgetName(b)}」已啟用。`, data.warning);
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  async function remove(b: Budget) {
    const ok = await confirm({
      title: `刪除「${budgetName(b)}」這筆預算？`,
      body: "以後不會再通知，它的通知紀錄也會一起刪掉，刪掉就找不回來。只是暫時不想收到通知，請改按「停用」。",
      confirmLabel: "刪除預算",
      danger: true,
      action: () => sendJson(`/api/budgets/${b.id}`, "DELETE"),
    });
    if (!ok) return;
    setGone((prev) => [...prev, b.id]);
    done(`「${budgetName(b)}」已刪除。`);
  }

  return (
    <>
      <PageHead
        title="預算告警"
        desc="設好每個月想花多少，快超過時通知你。"
        help="budgets"
        actions={
          budgets ? (
            <Button
              variant="primary"
              disabledReason={addBlockedReason(hasGlobal, freeApps.length, apps !== null)}
              onClick={() => setAdding(true)}
            >
              新增預算
            </Button>
          ) : undefined
        }
      />

      {fx === null ? (
        <Notice tone="warn" className="bud-fx">
          匯率讀不到，先只顯示美金。
        </Notice>
      ) : null}

      <section className="block" id="budgets">
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">預算提醒</h2>
            <span className="bud-kind">只通知，不會擋</span>
          </div>

          {!budgets ? (
            <DataState kind="error" what="預算" />
          ) : rows.length === 0 ? (
            <DataState kind="empty" title="還沒有任何預算" action={<Button onClick={() => setAdding(true)}>新增第一筆預算</Button>}>
              設好之後，這裡會顯示這個月用掉多少、還剩多少。按「新增第一筆預算」，填一個每月金額就完成。
            </DataState>
          ) : (
            <>
              {spendUnreadable ? <DataState kind="error" what="這個月的花費" /> : null}
              <ul className="bud-list">
                {rows.map((b) => (
                  <BudgetRow
                    key={b.id}
                    b={b}
                    fx={fx}
                    unreadable={spendUnreadable}
                    onEdit={() => setEditing(b)}
                    onToggle={() => toggle(b)}
                    onRemove={() => {
                      void remove(b);
                    }}
                  />
                ))}
              </ul>
            </>
          )}
          <CheckLine check={check} />
          {budgets && rows.length > 0 && gap ? (
            <Notice title={gap.title}>
              {gap.body}。現在的狀態看<Link href="/settings">「設定」</Link>，一步一步的做法看
              <Link href="/manual#env">說明頁的「安裝時設定怎麼改」</Link>。
              {autoCheck ? null : (
                <>
                  主機也要排定每小時跑一次檢查，看<Link href="/manual#jobs">「主機上的定時工作」</Link>。
                </>
              )}
            </Notice>
          ) : null}
        </div>
      </section>

      {adding || editing ? (
        <BudgetDialog
          key={editing?.id ?? "new"}
          budget={editing}
          name={editing ? budgetName(editing) : ""}
          hasGlobal={hasGlobal}
          freeApps={freeApps}
          fx={fx}
          onSaved={(warning) => done(editing ? "預算已更新。" : "預算已新增。", warning)}
          onUnchanged={() => toast.info("沒有改任何欄位，維持原樣。")}
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}

/** 主機的定時檢查現況。沒啟用時由下面的提示說明，這裡不重複。 */
function CheckLine({ check }: { check: CheckState }) {
  if (check.kind === "off") return null;
  if (check.kind === "unknown") return <p className="bud-sub">讀不到上次自動檢查的時間。</p>;
  if (check.kind === "running") return <p className="bud-sub">上次自動檢查：{formatTaipei(check.at)}。</p>;
  return (
    <Notice
      tone="warn"
      title={check.kind === "stopped" ? "主機的自動檢查停了" : "還沒收到主機的自動檢查"}
    >
      {check.kind === "stopped"
        ? `最後一次是 ${formatTaipei(check.at)}。現在超過預算不會寄信。`
        : "通行碼填好了，但主機還沒有來檢查過。剛安裝或剛更新的話，等下一個整點再看。"}
      做法看<Link href="/manual#auto-check-stopped">「自動檢查沒有在跑」</Link>。
    </Notice>
  );
}

function forecastText(f: Forecast): string {
  if (f.kind === "over") return "這個月已經超過了。";
  if (f.kind === "none") return "這個月還沒有花費。";
  const total = `月底約 US$${formatUsd(f.monthTotal)}`;
  return f.kind === "hit"
    ? `照這個月的平均速度，${dayText(f.day)}會超過（${total}）。`
    : `照這個月的平均速度，這個月不會超過（${total}）。`;
}

function BudgetRow({
  b,
  fx,
  unreadable,
  onEdit,
  onToggle,
  onRemove,
}: {
  b: Budget;
  fx: number | null;
  unreadable: boolean;
  onEdit: () => void;
  onToggle: () => Promise<void>;
  onRemove: () => void;
}) {
  const name = budgetName(b);
  const left = b.monthly_limit - b.spend;
  return (
    <li className={b.enabled ? "bud-row" : "bud-row bud-off"}>
      <div className="bud-main">
        <h3 className="bud-name">
          {name}{" "}
          {!b.enabled ? (
            <span className="bud-sub">已停用，不會通知</span>
          ) : unreadable ? null : (
            <span className={LEVEL_CLASS[b.level]}>{LEVEL_TEXT[b.level]}</span>
          )}
        </h3>
        {unreadable ? (
          <p>這個月用掉多少，暫時讀不到。</p>
        ) : (
          <>
            <p className="bud-figure">
              <span className="stat-figure">
                <span className="unit">US$</span>
                {formatUsd(b.spend)}
              </span>
              <span>
                已用 {b.pct.toFixed(1)}%，{left >= 0 ? "還剩" : "超過"}{" "}
                <strong className="num">US${formatUsd(Math.abs(left))}</strong>
              </span>
            </p>
            {b.enabled ? <p>{forecastText(b.forecast)}</p> : null}
          </>
        )}
      </div>
      <div className="bud-money">
        <p className="bud-amt">每月 <span className="num">US${formatUsd(b.monthly_limit)}</span></p>
        {fx ? <p>約 NT${formatTwd(b.monthly_limit * fx)}</p> : null}
        <p>
          到 {b.warn_pct}% 與 {b.critical_pct}% 時通知
        </p>
      </div>
      {unreadable ? null : (
        <div className="rankbar bud-bar" aria-hidden="true">
          <i className={BAR_CLASS[b.level]} style={{ width: `${Math.min(b.pct, 100)}%` }} />
        </div>
      )}
      <div className="bud-foot">
        <div className="bud-actions">
          <Button size="sm" onClick={onEdit} aria-label={`編輯 ${name}`}>
            編輯
          </Button>
          <Button size="sm" onClick={onToggle} aria-label={`${b.enabled ? "停用" : "啟用"} ${name}`}>
            {b.enabled ? "停用" : "啟用"}
          </Button>
          <Button size="sm" variant="danger" onClick={onRemove} aria-label={`刪除 ${name}`}>
            刪除
          </Button>
        </div>
        {unreadable ? null : (
          <Disclosure title="花費怎麼算的">
            {b.gcpAttributable ? (
              <>
                <p>
                  經閘道 US${formatUsd(b.spendGateway)}，加上直接呼叫 Google 雲端（估算）US${formatUsd(b.spendGcp)}，合計 US$
                  {formatUsd(b.spendGateway + b.spendGcp)}。
                </p>
                <p>
                  這筆預算用的是「{b.include_gcp ? "兩者合計" : "只算經閘道的"}」。改用「
                  {b.include_gcp ? "只算經閘道的" : "兩者合計"}」會是 {b.pctAlt.toFixed(1)}%，按「編輯」可以換。
                </p>
              </>
            ) : (
              <p>只算經閘道的花費。直接呼叫 Google 雲端的，分不出是哪個軟體用的，所以沒有算進來。</p>
            )}
          </Disclosure>
        )}
      </div>
    </li>
  );
}
