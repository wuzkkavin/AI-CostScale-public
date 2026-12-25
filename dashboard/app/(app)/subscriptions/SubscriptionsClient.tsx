"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, DataState, PageHead, useConfirm, useToast } from "@/components/ui";
import { formatTwd } from "@/lib/format";
import { sumShown } from "@/lib/money-sum";
import { sendJson } from "@/lib/subs-send";
import {
  defaultCurrency,
  moneySign,
  monthlyTwd,
  needsFx,
  nextBilling,
  payable,
  reviewText,
  type ChargeView,
  type FxView,
  type SubView,
} from "@/lib/subs-view";
import { errorText } from "@/lib/ui-form";
import ChargesPanel from "./ChargesPanel";
import SubDialog from "./SubDialog";

export default function SubscriptionsClient({
  subs,
  charges,
  fx,
  today,
  usage,
  settings,
}: {
  /** null 是讀不到，不是沒有。charges 與 fx 也一樣。 */
  subs: SubView[] | null;
  charges: ChargeView[] | null;
  fx: FxView;
  /** 台北的今天，YYYY-MM-DD。 */
  today: string;
  usage: React.ReactNode;
  settings: React.ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SubView | null>(null);
  /** 剛刪掉的，不等重新讀取就先從畫面拿掉。 */
  const [gone, setGone] = useState<number[]>([]);

  const rows = subs?.filter((s) => !gone.includes(s.id)) ?? [];
  const shownCharges = charges?.filter((c) => !gone.includes(Number(c.sub_id))) ?? null;
  const active = rows.filter((s) => s.status === "active");
  const stopped = rows.filter((s) => s.status !== "active");
  const monthly = sumShown(active.map((s) => monthlyTwd(s, fx)));
  const refresh = () => router.refresh();

  async function toggle(s: SubView) {
    const stop = s.status === "active";
    try {
      await sendJson(`/api/subscriptions/${s.id}`, "PATCH", { status: stop ? "cancelled" : "active" });
      toast.success(
        stop ? `「${s.service}」已停用，不再算進每月固定支出，扣款紀錄還在。` : `「${s.service}」已重新啟用。`
      );
      refresh();
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  async function remove(s: SubView) {
    const mine = shownCharges?.filter((c) => Number(c.sub_id) === Number(s.id)) ?? null;
    const lost =
      mine === null
        ? "它的扣款紀錄會一起刪掉。"
        : mine.length === 0
          ? "它還沒有扣款紀錄。"
          : `它的 ${mine.length} 筆扣款紀錄（共 NT$${formatTwd(
              sumShown(mine.map((c) => Number(c.amount_twd)))
            )}）會一起刪掉，扣款合計也會跟著變少。`;
    const ok = await confirm({
      title: `刪除「${s.service}」？`,
      body: (
        <>
          <p>{lost}刪掉就找不回來。</p>
          <p>只是不再訂閱的話，請改按「停用」，紀錄會留著。要改月費或扣款日，請按「編輯」。</p>
        </>
      ),
      confirmLabel: "刪除訂閱",
      danger: true,
      typeToConfirm: mine?.length === 0 ? undefined : s.service,
      action: () => sendJson(`/api/subscriptions/${s.id}`, "DELETE"),
    });
    if (!ok) return;
    setGone((prev) => [...prev, s.id]);
    toast.success(`「${s.service}」已刪除。`);
    refresh();
  }

  const addButton = (
    <Button variant="primary" onClick={() => setAdding(true)}>
      新增訂閱
    </Button>
  );

  return (
    <>
      <PageHead
        title="訂閱"
        desc="每個月固定要付的 AI 服務，不管用多少都一樣的錢。"
        help="subscriptions"
        actions={subs ? addButton : undefined}
      />

      <section className="block">
        <div className="subs-top">
          <div className="ledger-cell">
            <h2 className="subs-label">每月固定支出</h2>
            {!subs ? (
              <DataState kind="error" what="訂閱" />
            ) : monthly === null ? (
              <DataState kind="error" what="匯率">
                有外幣訂閱要換算，所以現在算不出台幣總額。
              </DataState>
            ) : (
              <>
                <div className="hero-figure">
                  <span className="unit">NT$</span>
                  {formatTwd(monthly)}
                </div>
                <dl className="note-rows">
                  <dt>一年約</dt>
                  <dd>NT${formatTwd(monthly * 12)}</dd>
                  <dt>使用中</dt>
                  <dd>{active.length} 個</dd>
                  {stopped.length > 0 ? (
                    <>
                      <dt>已停用（不計入）</dt>
                      <dd>{stopped.length} 個</dd>
                    </>
                  ) : null}
                </dl>
                <p className="subs-sub">
                  已含稅{active.some((s) => s.billing_cycle === "yearly") ? "，年繳的除以 12" : ""}
                  {fx && active.some((s) => s.currency !== "TWD") ? `，1 美元＝${fx.rate.toFixed(2)} 台幣${fx.rate === fx.base ? "" : "（含手續費）"}` : ""}
                </p>
              </>
            )}
          </div>
          {usage}
        </div>
      </section>

      <section className="block tight">
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">訂閱清單</h2>
            {subs ? <span className="subs-sub">{rows.length} 筆</span> : null}
          </div>
          {!subs ? (
            <DataState kind="error" what="訂閱清單" />
          ) : rows.length === 0 ? (
            <DataState kind="empty" title="還沒有登記任何訂閱" action={<Button onClick={() => setAdding(true)}>新增第一個訂閱</Button>}>
              把每個月固定付費的服務登記進來，例如 ChatGPT、Claude，就能看到每月總共付多少。按「新增第一個訂閱」，填名稱、月費與扣款日。
            </DataState>
          ) : (
            <ul className="subs-list">
              {[...active, ...stopped].map((s) => (
                <SubRow
                  key={s.id}
                  s={s}
                  fx={fx}
                  today={today}
                  onEdit={() => setEditing(s)}
                  onToggle={() => toggle(s)}
                  onRemove={() => {
                    void remove(s);
                  }}
                />
              ))}
            </ul>
          )}
          <p className="subs-links">
            <Link href="/usage">看這些訂閱實際用了多少</Link>
            <Link href="/keys#models">看訂閱可以用哪些模型</Link>
          </p>
        </div>
      </section>

      <ChargesPanel charges={shownCharges} active={active} fx={fx} today={today} onChanged={refresh} />

      <section className="block tight">{settings}</section>

      {adding || editing ? (
        <SubDialog
          key={editing?.id ?? "new"}
          sub={editing}
          currency={defaultCurrency(rows)}
          fx={fx}
          onSaved={(name, changed) => {
            if (!changed) toast.info("沒有改任何欄位，維持原樣。");
            else toast.success(editing ? `「${name}」已更新。` : `已新增「${name}」。`);
            refresh();
          }}
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}

function SubRow({
  s,
  fx,
  today,
  onEdit,
  onToggle,
  onRemove,
}: {
  s: SubView;
  fx: FxView;
  today: string;
  onEdit: () => void;
  onToggle: () => Promise<void>;
  onRemove: () => void;
}) {
  const on = s.status === "active";
  const yearly = s.billing_cycle === "yearly";
  const tax = Number(s.tax_pct) || 0;
  const fee = Number(s.fee) || 0;
  const sign = moneySign(s.currency);
  const twd = monthlyTwd(s, fx);
  const review = s.review_at ? reviewText(s.review_at, today) : null;

  // 牌價到台幣中間經過哪些計算，逐項寫出來；什麼都沒加的台幣月繳就不必重複一次。
  const parts = [
    s.currency !== "TWD" || yearly || tax > 0 || needsFx(s)
      ? `定價 ${sign}${fee.toLocaleString("en-US")}${yearly ? "／年" : ""}`
      : "",
    tax > 0
      ? `加 ${tax}% 稅＝${sign}${payable(fee, tax).toLocaleString("en-US", { maximumFractionDigits: 2 })}`
      : "",
    needsFx(s) && fx?.markupPct ? `含 ${fx.markupPct}% 國外交易服務費` : "",
    s.currency === "TWD" && s.overseas === null ? "還沒確認有沒有國外交易服務費，先不計" : "",
  ].filter(Boolean);

  return (
    <li className={on ? "subs-row" : "subs-row subs-off"}>
      <div className="subs-main">
        <h3 className="subs-name">
          {s.service}
          {s.plan ? ` · ${s.plan}` : ""}
          {on ? null : <span className="subs-tag">已停用</span>}
        </h3>
        <p>
          {yearly ? `每年 ${s.billing_month ?? 1} 月 ${s.billing_day} 日扣款` : `每月 ${s.billing_day} 日扣款`}
          {on ? `，下次 ${nextBilling(s, today)}` : ""}
        </p>
        {review ? <p className={review.urgent ? "k-warn" : undefined}>{review.text}</p> : null}
        {s.note ? <p>{s.note}</p> : null}
      </div>
      <div className="subs-money">
        <div className="subs-amt">
          {twd === null ? (
            "暫時讀不到匯率"
          ) : (
            <>
              每月 <span className="num">NT${formatTwd(twd)}</span>
            </>
          )}
        </div>
        {parts.map((t) => (
          <p key={t}>{t}</p>
        ))}
      </div>
      <div className="subs-actions">
        <Button size="sm" onClick={onEdit} aria-label={`編輯 ${s.service}`}>
          編輯
        </Button>
        <Button size="sm" onClick={onToggle} aria-label={`${on ? "停用" : "啟用"} ${s.service}`}>
          {on ? "停用" : "啟用"}
        </Button>
        <Button size="sm" variant="danger" onClick={onRemove} aria-label={`刪除 ${s.service}`}>
          刪除
        </Button>
      </div>
    </li>
  );
}
