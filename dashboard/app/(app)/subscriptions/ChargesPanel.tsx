"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import {
  Button,
  DataState,
  Dialog,
  DialogClose,
  DialogSubmit,
  Disclosure,
  Field,
  FieldGrid,
  Notice,
  useConfirm,
  useFormDialog,
  useToast,
} from "@/components/ui";
import { hasChanges } from "@/lib/board-edit";
import { formatTwd } from "@/lib/format";
import { sendJson } from "@/lib/subs-send";
import { chargeStats, moneySign, payable, type ChargeView, type FxView, type SubView } from "@/lib/subs-view";
import { isDate, parseNumber } from "@/lib/ui-form";

/** 查詢一次最多給這麼多筆，滿了就代表更早的沒有列出來。 */
const CHARGE_LIMIT = 60;

/** 帳目固定兩位小數，3166.80 不會印成 3,166.8。 */
const cents = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function diffText(c: ChargeView): string {
  const d = Number(c.actual_twd) - Number(c.amount_twd);
  return Math.abs(d) < 0.005 ? "跟預期一樣" : d > 0 ? `比預期多 ${cents(d)}` : `比預期少 ${cents(-d)}`;
}

/** 已經發生的扣款。金額是扣款當天的快照，不用現在的匯率重算。 */
export default function ChargesPanel({
  charges,
  active,
  fx,
  today,
  onChanged,
}: {
  /** null 是讀不到。 */
  charges: ChargeView[] | null;
  active: SubView[];
  fx: FxView;
  today: string;
  onChanged: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const ask = useFormDialog();
  const [adding, setAdding] = useState(false);
  /** 剛刪掉的，不等重新讀取就先從畫面拿掉。 */
  const [gone, setGone] = useState<number[]>([]);

  const rows = charges?.filter((c) => !gone.includes(c.id)) ?? [];
  const stats = chargeStats(rows, fx);
  const hasForeign = rows.some((c) => c.currency !== "TWD");

  async function reconcile(c: ChargeView) {
    const saved = await ask({
      title: `「${c.service}」${c.charged_on} 實際扣了多少？`,
      body: (
        <p>
          填信用卡帳單上這筆的台幣總額。海外消費在帳單上會分成兩行：消費金額、國外交易服務費，<strong>兩行要加起來填</strong>
          。系統算的是 NT${cents(Number(c.amount_twd))}。
        </p>
      ),
      submitLabel: "儲存實際金額",
      fields: [
        {
          name: "actual",
          label: "帳單上的台幣總額",
          type: "number",
          prefix: "NT$",
          defaultValue: c.actual_twd == null ? null : Number(c.actual_twd),
          required: c.actual_twd == null,
          hint: c.actual_twd == null ? undefined : "清空再儲存，就會變回「還沒對帳」。",
          validate: (v) => (v === null || Number(v) > 0 ? null : "要填大於 0 的金額。"),
        },
      ],
      onSubmit: (v) => sendJson(`/api/subscription-charges/${c.id}`, "PATCH", { actualTwd: v.actual }),
    });
    if (!saved) return;
    toast.success(saved.actual === null ? "已清除實際金額。" : "實際金額已儲存。");
    onChanged();
  }

  async function remove(c: ChargeView) {
    const ok = await confirm({
      title: `刪除「${c.service}」${c.charged_on} 補記的這一筆？`,
      body: `NT$${cents(Number(c.amount_twd))} 會從扣款歷史與合計拿掉，刪掉就找不回來。填錯時，刪掉之後再補記一次就好。`,
      confirmLabel: "刪除這一筆",
      danger: true,
      action: () => sendJson(`/api/subscription-charges/${c.id}`, "DELETE"),
    });
    if (!ok) return;
    setGone((prev) => [...prev, c.id]);
    toast.success("已刪除補記的扣款。");
    onChanged();
  }

  return (
    <section className="block tight" id="charges">
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">扣款歷史</h2>
          <span className="subs-sub">已經扣掉的錢，金額照扣款當天的匯率記下來</span>
          <span className="spacer" />
          {charges ? (
            <Button
              size="sm"
              disabledReason={active.length === 0 ? "要先有使用中的訂閱，才能補記扣款。" : null}
              onClick={() => setAdding(true)}
            >
              補記一筆扣款
            </Button>
          ) : null}
        </div>

        {!charges ? (
          <DataState kind="error" what="扣款歷史" />
        ) : rows.length === 0 ? (
          <DataState kind="empty" title="還沒有扣款紀錄">
            到了扣款日，系統會自動把那天的金額和匯率記在這裡，不用自己填。月中升級補的差額不會自動出現，要按「補記一筆扣款」。
          </DataState>
        ) : (
          <>
            <div className="subs-stats">
              <div>
                <span className="subs-label">{rows.length >= CHARGE_LIMIT ? `最近 ${rows.length} 筆合計` : "已扣款合計"}</span>
                <div className="stat-figure">
                  <span className="unit">NT$</span>
                  {formatTwd(stats.total)}
                </div>
                <p className="subs-sub">
                  {rows.length} 筆，每筆先四捨五入到元再相加。最近一筆在 {rows[0].charged_on}
                </p>
              </div>
              {hasForeign ? (
                <>
                  <div>
                    <span className="subs-label">換成今天的匯率會是</span>
                    {stats.atToday === null || stats.drift === null ? (
                      <p className="subs-sub">算不出來，暫時讀不到匯率</p>
                    ) : (
                      <>
                        <div className="stat-figure">
                          <span className="unit">NT$</span>
                          {formatTwd(stats.atToday)}
                        </div>
                        <p className="subs-sub">
                          {stats.drift === 0
                            ? "跟合計一樣"
                            : `比合計${stats.drift > 0 ? "多" : "少"} NT$${formatTwd(Math.abs(stats.drift))}`}
                          ，只供參考。今天匯率 {fx?.base.toFixed(4)}（不含手續費，
                          {fx?.day ? `${fx.day}${fx.stale ? "，超過兩天沒更新" : ""}` : "備用匯率"}）
                        </p>
                      </>
                    )}
                  </div>
                  <div>
                    <span className="subs-label">信用卡實際多收幾 %</span>
                    <div className="stat-figure">{stats.impliedPct === null ? "—" : `${stats.impliedPct.toFixed(2)}%`}</div>
                    <p className="subs-sub">
                      {stats.impliedPct === null
                        ? `還沒對帳，先用 ${stats.assumedPct ?? "—"}% 估算`
                        : `依 ${stats.checkedCount} 筆已對帳的扣款算出，原本估 ${stats.assumedPct ?? "—"}%`}
                    </p>
                  </div>
                </>
              ) : null}
            </div>

            <div className="table-scroll" tabIndex={0} role="region" aria-label="扣款歷史">
              <table className="ledger subs-charges">
                <thead>
                  <tr>
                    <th>扣款日</th>
                    <th>訂閱</th>
                    <th>定價</th>
                    <th>系統算的台幣</th>
                    <th>帳單實際扣的</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <ChargeRow
                      key={c.id}
                      c={c}
                      onReconcile={() => {
                        void reconcile(c);
                      }}
                      onRemove={() => {
                        void remove(c);
                      }}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <Disclosure title="金額跟帳單不同時怎麼辦？">
              <p>
                系統在扣款日自動記下的，是已經發生的事，所以不能刪。金額跟帳單不同時，按「填實際金額」，把帳單上的數字填進去。
              </p>
              <p>標「補記」的是自己加的，可以刪掉再重新補一次。</p>
            </Disclosure>
          </>
        )}
      </div>

      {adding ? (
        <ChargeDialog
          active={active}
          fx={fx}
          today={today}
          onSaved={() => {
            toast.success("已補記一筆扣款。");
            onChanged();
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </section>
  );
}

function ChargeRow({ c, onReconcile, onRemove }: { c: ChargeView; onReconcile: () => void; onRemove: () => void }) {
  const manual = c.source === "manual";
  const tax = Number(c.tax_pct) || 0;
  const sign = moneySign(c.currency);
  const details = [
    tax > 0 ? `加 ${tax}% 稅＝${sign}${cents(payable(Number(c.fee), tax))}` : "",
    c.currency === "TWD"
      ? ""
      : `匯率 ${Number(c.fx_rate).toFixed(4)}${manual ? "（補記那天）" : ""}，加 ${Number(c.markup_pct)}% 手續費`,
  ].filter(Boolean);
  return (
    <tr>
      <td data-label="扣款日" className="t-date">
        {c.charged_on}
        {manual ? <small>補記</small> : null}
      </td>
      <td data-label="訂閱">
        <span>
          <strong>{c.service}</strong>
          {c.plan ? ` · ${c.plan}` : ""}
        </span>
        {c.note ? <small>{c.note}</small> : null}
      </td>
      <td data-label="定價">
        <span className="num">
          {sign}
          {Number(c.fee).toLocaleString("en-US")}
        </span>
        {details.map((t) => (
          <small key={t}>{t}</small>
        ))}
      </td>
      <td data-label="系統算的台幣" className="num">
        NT${cents(Number(c.amount_twd))}
      </td>
      <td data-label="帳單實際扣的">
        {c.actual_twd == null ? (
          <Button size="sm" onClick={onReconcile}>
            填實際金額
          </Button>
        ) : (
          <>
            <span>
              <span className="num">NT${cents(Number(c.actual_twd))}</span>{" "}
              <Button size="sm" variant="text" onClick={onReconcile} aria-label={`修改 ${c.service} ${c.charged_on} 的實際金額`}>
                修改
              </Button>
            </span>
            <small>{diffText(c)}</small>
          </>
        )}
      </td>
      <td className="t-act">
        {manual ? (
          <Button size="sm" variant="danger" onClick={onRemove}>
            刪除
          </Button>
        ) : null}
      </td>
    </tr>
  );
}

type ChargeDraft = { subId: string; day: string; fee: string; currency: string; note: string };

/** 補記一筆。送出前一定再確認一次：帳目寫下去之後只能刪掉重補。 */
function ChargeDialog({
  active,
  fx,
  today,
  onSaved,
  onClose,
}: {
  active: SubView[];
  fx: FxView;
  today: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const [initial] = useState<ChargeDraft>(() => ({
    subId: String(active[0].id),
    day: today,
    fee: "",
    currency: active[0].currency,
    note: "",
  }));
  const [d, setD] = useState(initial);
  const [errors, setErrors] = useState<{ day?: string; fee?: string }>({});
  const sub = active.find((s) => String(s.id) === d.subId) ?? active[0];
  const fee = parseNumber(d.fee);
  const foreign = d.currency !== "TWD";
  // 跟伺服器寫入時同一套算法：用今天的匯率加手續費，填的金額視為已含稅。
  const twd = fee === null || fee <= 0 ? null : foreign ? (fx ? fee * fx.rate : null) : fee;

  function set(patch: Partial<ChargeDraft>) {
    setD((prev) => ({ ...prev, ...patch }));
    setErrors({});
  }

  async function save() {
    const bad: typeof errors = {};
    if (!isDate(d.day)) bad.day = "請選扣款日。";
    else if (d.day > today) bad.day = "不能選未來的日期。還沒扣的，到了那天系統會自動記。";
    if (fee === null || fee <= 0) bad.fee = "請填大於 0 的金額。";
    if (bad.day || bad.fee) {
      flushSync(() => setErrors(bad));
      document.getElementById(bad.day ? "charge-day" : "charge-fee")?.focus();
      return false;
    }
    const money = `${moneySign(d.currency)}${(fee as number).toLocaleString("en-US")}`;
    const ok = await confirm({
      title: `補記「${sub.service}」${d.day} 的 ${money}？`,
      body: (
        <ul>
          <li>{twd !== null && foreign ? `會用今天的匯率換算，記成約 NT$${formatTwd(twd)}，` : ""}加進扣款歷史與合計。</li>
          <li>方案會記成「{sub.plan ?? "沒有填"}」。剛升級的話，請先回去把方案改成新的。</li>
          <li>系統不會檢查有沒有重複，同一筆補兩次就會變成兩筆。</li>
          <li>記下之後不能修改，填錯要刪掉再補。</li>
        </ul>
      ),
      confirmLabel: "補記這一筆",
      action: () =>
        sendJson("/api/subscription-charges", "POST", {
          subId: sub.id,
          chargedOn: d.day,
          fee,
          currency: d.currency,
          note: d.note.trim(),
        }),
    });
    if (!ok) return false;
    onSaved();
  }

  return (
    <Dialog
      title="補記一筆扣款"
      onClose={onClose}
      onSubmit={save}
      dirty={hasChanges(initial, d)}
      footer={
        <>
          <DialogClose />
          <DialogSubmit>下一步</DialogSubmit>
        </>
      }
    >
      <p>
        用來記這一次額外付的錢，例如月中升級補的差額。固定的月費不用補，扣款日會自動記。以後每個月的價錢變了，請改用訂閱清單的「編輯」。
      </p>
      <FieldGrid>
        <Field label="哪一個訂閱">
          <select
            value={d.subId}
            onChange={(e) => {
              const next = active.find((s) => String(s.id) === e.target.value);
              set({ subId: e.target.value, currency: next?.currency ?? d.currency });
            }}
          >
            {active.map((s) => (
              <option key={s.id} value={s.id}>
                {s.service}
                {s.plan ? `（${s.plan}）` : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="哪一天扣的" required error={errors.day}>
          <input id="charge-day" type="date" value={d.day} max={today} onChange={(e) => set({ day: e.target.value })} />
        </Field>
        <Field label="實際付了多少" required error={errors.fee} hint="填收據上的總額，稅已經算在裡面。">
          <input
            id="charge-fee"
            value={d.fee}
            onChange={(e) => set({ fee: e.target.value })}
            inputMode="decimal"
            autoComplete="off"
            data-autofocus
          />
        </Field>
        <Field label="幣別">
          <select value={d.currency} onChange={(e) => set({ currency: e.target.value })}>
            <option value="TWD">台幣</option>
            <option value="USD">美金</option>
            {!["TWD", "USD"].includes(d.currency) ? <option value={d.currency}>{d.currency}</option> : null}
          </select>
        </Field>
      </FieldGrid>
      <Field label="說明（選填）">
        <input value={d.note} onChange={(e) => set({ note: e.target.value })} placeholder="例如 升級補差額" maxLength={200} autoComplete="off" />
      </Field>
      {foreign && !fx ? <Notice tone="warn">暫時讀不到匯率，現在還不能補記外幣扣款。請稍後再試。</Notice> : null}
    </Dialog>
  );
}
