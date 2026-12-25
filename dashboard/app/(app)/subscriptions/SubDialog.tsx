"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import { Dialog, DialogClose, DialogSubmit, Disclosure, Field, FieldGrid, Notice } from "@/components/ui";
import { hasChanges } from "@/lib/board-edit";
import { formatTwd } from "@/lib/format";
import { sendJson } from "@/lib/subs-send";
import { checkDraft, draftOf, editBody, moneySign, monthlyTwd, type FxView, type SubDraft, type SubView } from "@/lib/subs-view";

const range = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));

/** 新增與編輯共用同一張表單。sub 是 null 就是新增。 */
export default function SubDialog({
  sub,
  currency,
  fx,
  onSaved,
  onClose,
}: {
  sub: SubView | null;
  /** 新增時預設的幣別，空字串是要自己選。 */
  currency: string;
  fx: FxView;
  /** changed 是 false 代表什麼都沒改，沒有送出。 */
  onSaved: (name: string, changed: boolean) => void;
  onClose: () => void;
}) {
  const [initial] = useState(() => draftOf(sub, currency));
  const [d, setD] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof SubDraft, string>>>({});

  function set(patch: Partial<SubDraft>) {
    setD((prev) => ({ ...prev, ...patch }));
    setErrors((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(patch) as (keyof SubDraft)[]) delete next[k];
      return next;
    });
  }
  const bind = (key: keyof SubDraft) => ({
    id: `sub-${key}`,
    value: d[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set({ [key]: e.target.value }),
  });

  /** 外幣一律是國外交易；改回原本的幣別時，還原原本填的答案。 */
  function changeCurrency(next: string) {
    const overseas = next === initial.currency ? initial.overseas : next && next !== "TWD" ? "true" : "";
    set({ currency: next, overseas });
  }

  async function save() {
    const { errors: bad, body } = checkDraft(d);
    const order = ["service", "currency", "fee", "tax", "month", "day"] as const;
    const first = order.find((k) => bad[k]);
    if (first) {
      flushSync(() => setErrors(bad));
      document.getElementById(`sub-${first}`)?.focus();
      return false;
    }
    const send = sub ? editBody(initial, d) : body;
    const changed = Object.keys(send).length > 0;
    if (changed) await sendJson(sub ? `/api/subscriptions/${sub.id}` : "/api/subscriptions", sub ? "PATCH" : "POST", send);
    onSaved(d.service.trim(), changed);
  }

  const yearly = d.cycle === "yearly";
  const feeName = yearly ? "年費" : "月費";
  const foreign = d.currency !== "" && d.currency !== "TWD";
  const { errors: now, body } = checkDraft(d);
  const monthly =
    d.currency && !now.fee && !now.tax
      ? monthlyTwd(
          {
            fee: Number(body.fee),
            tax_pct: Number(body.taxPct),
            currency: d.currency,
            billing_cycle: d.cycle,
            overseas: body.overseas as boolean | null,
          },
          fx
        )
      : undefined;

  return (
    <Dialog
      size="lg"
      title={sub ? `編輯「${sub.service}」` : "新增訂閱"}
      onClose={onClose}
      onSubmit={save}
      dirty={hasChanges(initial, d)}
      footer={
        <>
          <DialogClose />
          <DialogSubmit>{sub ? "儲存修改" : "新增訂閱"}</DialogSubmit>
        </>
      }
    >
      {sub ? <p>改完從下一次扣款開始算，已經發生的扣款不會變。</p> : null}
      <FieldGrid>
        <Field label="服務名稱" required error={errors.service}>
          <input {...bind("service")} placeholder="例如 ChatGPT" autoComplete="off" />
        </Field>
        <Field label="方案（選填）" hint="同一個服務有不同方案時，方便分辨。">
          <input {...bind("plan")} placeholder="例如 Plus" autoComplete="off" />
        </Field>
        <Field label="多久扣一次">
          <select {...bind("cycle")}>
            <option value="monthly">每個月</option>
            <option value="yearly">每年</option>
          </select>
        </Field>
        <Field label="幣別" required error={errors.currency} hint="看信用卡帳單或收據上的定價是哪一種。">
          <select {...bind("currency")} onChange={(e) => changeCurrency(e.target.value)}>
            {d.currency === "" ? <option value="">請選擇</option> : null}
            <option value="TWD">台幣</option>
            <option value="USD">美金</option>
            {foreign && d.currency !== "USD" ? <option value={d.currency}>{d.currency}</option> : null}
          </select>
        </Field>
        <Field
          label={feeName}
          prefix={d.currency ? moneySign(d.currency).trim() : undefined}
          required
          error={errors.fee}
          hint="填還沒加稅的定價。價格已經含稅時，直接填，稅率留空。"
        >
          <input {...bind("fee")} inputMode="decimal" autoComplete="off" />
        </Field>
        <Field label="另外加的稅（選填）" unit="%" error={errors.tax} hint="收據上另外加 5% 營業稅就填 5。">
          <input {...bind("tax")} inputMode="decimal" autoComplete="off" />
        </Field>
        {yearly ? (
          <Field label="扣款月份" required error={errors.month}>
            <select {...bind("month")}>
              {d.month === "" ? <option value="">請選擇</option> : null}
              {range(12).map((m) => (
                <option key={m} value={m}>
                  {m} 月
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label="扣款日" required error={errors.day} hint="29、30、31 號扣款的，請選 28。">
          <select {...bind("day")}>
            {d.day === "" ? <option value="">請選擇</option> : null}
            {range(28).map((n) => (
              <option key={n} value={n}>
                {n} 日
              </option>
            ))}
          </select>
        </Field>
        <Field label="複查日（選填）" hint="到了這天會提醒你回來看，適合臨時升級或打算退訂時用。">
          <input {...bind("review")} type="date" />
        </Field>
        <Field label="備註（選填）">
          <input {...bind("note")} autoComplete="off" />
        </Field>
      </FieldGrid>
      {d.currency === "TWD" ? (
        <Disclosure
          title="帳單上多一行「國外交易服務費」？"
          hint="少數用台幣計價的國外服務才有"
          defaultOpen={initial.overseas !== ""}
        >
          <Field
            label="帳單上有沒有另一行國外交易服務費"
            hint={`選「有」會加上 ${fx ? `${fx.markupPct}%` : "手續費"}。還沒收到帳單就先選「還沒確認」，不會加。`}
          >
            <select {...bind("overseas")}>
              <option value="">還沒確認</option>
              <option value="true">有</option>
              <option value="false">沒有</option>
            </select>
          </Field>
        </Disclosure>
      ) : null}
      {monthly !== undefined ? (
        <Notice>
          {monthly === null ? (
            "暫時讀不到匯率，還算不出台幣金額。可以先儲存，讀得到之後會自動算。"
          ) : (
            <>
              會算進每月固定支出：<strong>約 NT${formatTwd(monthly)}</strong>
              {yearly ? "（年費除以 12）" : ""}。
              {foreign && fx
                ? `用 1 美元＝${fx.base.toFixed(2)} 台幣${fx.markupPct ? `，再加 ${fx.markupPct}% 國外交易手續費` : ""}換算。`
                : ""}
            </>
          )}
        </Notice>
      ) : null}
    </Dialog>
  );
}
