"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import { Button, Dialog, DialogClose, DialogSubmit, Field, FieldGrid } from "@/components/ui";
import { hasChanges } from "@/lib/board-edit";
import { thresholdHint } from "@/lib/budget-view";
import { changedFields } from "@/lib/changed-fields";
import { formatTwd, formatUsd } from "@/lib/format";
import { moneyUsd, startMoney, switchMoney } from "@/lib/money-input";
import { effectiveScope, pickBudgetAppId } from "@/lib/subs-budget";
import { sendJson } from "@/lib/subs-send";
import { parseNumber } from "@/lib/ui-form";
import type { Budget } from "./BudgetsClient";

type Draft = {
  scope: "global" | "app" | null;
  appId: string;
  label: string;
  warn: string;
  crit: string;
  gcp: "1" | "0";
};
type Errors = Partial<Record<"limit" | "warn" | "crit", string>>;

const pct = (raw: string) => {
  const n = parseNumber(raw);
  return n !== null && Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
};

/** 表單內容換成伺服器收的欄位。 */
const sendable = (d: Draft, limit: number | null, scope: "global" | "app") => ({
  label: d.label.trim(),
  monthlyLimit: limit,
  warnPct: pct(d.warn),
  criticalPct: pct(d.crit),
  includeGcp: scope === "global" && d.gcp === "1",
});

/** 新增與編輯共用。budget 是 null 就是新增。 */
export default function BudgetDialog({
  budget,
  name,
  hasGlobal,
  freeApps,
  fx,
  onSaved,
  onUnchanged,
  onClose,
}: {
  budget: Budget | null;
  /** 編輯時的標題用。 */
  name: string;
  hasGlobal: boolean;
  /** 還沒有預算的軟體。 */
  freeApps: { id: number; name: string }[];
  fx: number | null;
  /** warning 有值代表存好了，但伺服器讀不回最新清單。 */
  onSaved: (warning: string | null) => void;
  /** 編輯時什麼都沒改就按儲存。 */
  onUnchanged: () => void;
  onClose: () => void;
}) {
  const [initial] = useState<Draft>(() => ({
    scope: null,
    appId: "",
    label: budget?.label ?? "",
    warn: String(budget?.warn_pct ?? 80),
    crit: String(budget?.critical_pct ?? 95),
    gcp: (budget?.include_gcp ?? true) ? "1" : "0",
  }));
  const [d, setD] = useState(initial);
  const startUsd = budget?.monthly_limit ?? null;
  const [money, setMoney] = useState(() => startMoney(startUsd, fx));
  const [errors, setErrors] = useState<Errors>({});

  // 送出值一律由目前的選項推導，畫面顯示的與送出的才會是同一個。
  const scope = budget?.scope ?? effectiveScope(d.scope, hasGlobal, freeApps.length);
  const appId = pickBudgetAppId(d.appId, freeApps);
  const limit = moneyUsd(money, fx);
  const twd = money.cur === "twd";

  function set(patch: Partial<Draft>) {
    setD((prev) => ({ ...prev, ...patch }));
    setErrors({});
  }

  async function save() {
    const warn = pct(d.warn);
    const crit = pct(d.crit);
    const bad: Errors = {};
    if (limit === null) bad.limit = twd ? "請填大於 0 的金額，換算後至少要 US$0.01。" : "請填大於 0 的金額，最少 0.01。";
    if (warn === null) bad.warn = "請填 1 到 100 的整數。";
    if (crit === null) bad.crit = "請填 1 到 100 的整數。";
    else if (warn !== null && crit <= warn) bad.crit = `要比第一次通知的 ${warn}% 大。`;
    const first = (["limit", "warn", "crit"] as const).find((k) => bad[k]);
    if (first) {
      flushSync(() => setErrors(bad));
      document.getElementById(`bud-${first}`)?.focus();
      return false;
    }
    const common = sendable(d, limit, scope);
    const send = budget ? changedFields(sendable(initial, startUsd, scope), common) : common;
    if (budget && Object.keys(send).length === 0) return onUnchanged();
    const data = budget
      ? await sendJson<{ warning?: string }>(`/api/budgets/${budget.id}`, "PATCH", send)
      : await sendJson<{ warning?: string }>("/api/budgets", "POST", {
          ...common,
          scope,
          ...(scope === "app" ? { appId: Number(appId) } : {}),
        });
    onSaved(data.warning ?? null);
  }

  return (
    <Dialog
      size="lg"
      title={budget ? `編輯「${name}」` : "新增預算"}
      onClose={onClose}
      onSubmit={save}
      dirty={hasChanges(initial, d) || limit !== startUsd || (limit === null && money.input !== "")}
      footer={
        <>
          <DialogClose />
          <DialogSubmit>{budget ? "儲存修改" : "新增預算"}</DialogSubmit>
        </>
      }
    >
      <p>花到門檻會通知你，但不會擋下軟體。要擋下，請到「軟體」頁設「每月硬上限」。</p>
      <FieldGrid>
        {budget ? null : (
          <Field
            label="要看誰的花費"
            hint={
              hasGlobal
                ? "全部軟體合計的預算已經有了，所以這裡只能選單一軟體。"
                : freeApps.length === 0
                  ? "目前沒有可以單獨設預算的軟體。"
                  : undefined
            }
          >
            <select value={scope} onChange={(e) => set({ scope: e.target.value as "global" | "app" })}>
              {hasGlobal ? null : <option value="global">全部軟體合計</option>}
              {freeApps.length === 0 ? null : <option value="app">單一軟體</option>}
            </select>
          </Field>
        )}
        {!budget && scope === "app" ? (
          <Field label="哪一個軟體" hint="已經有預算的不會列出來。">
            <select value={appId} onChange={(e) => set({ appId: e.target.value })}>
              {freeApps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <div className="bud-limit">
          <Field
            label={twd ? "每月預算，填台幣" : "每月預算，填美金"}
            prefix={twd ? "NT$" : "US$"}
            required
            error={errors.limit}
            hint={
              !fx
                ? "匯率暫時讀不到，現在只能用美金填。每月 1 日重新計算。"
                : limit === null
                  ? `例如 ${twd ? "300" : "10"}。每月 1 日重新計算。`
                  : twd
                    ? `約 US$${formatUsd(limit)}。存的是美金，匯率變動時台幣會跟著變。`
                    : `約 NT$${formatTwd(limit * fx)}`
            }
          >
            <input
              id="bud-limit"
              value={money.input}
              onChange={(e) => {
                setMoney({ ...money, input: e.target.value, exact: null });
                setErrors({});
              }}
              inputMode="decimal"
              autoComplete="off"
              data-autofocus
            />
          </Field>
          {fx ? (
            <Button
              size="sm"
              variant="text"
              onClick={() => {
                setMoney(switchMoney(money, twd ? "usd" : "twd", fx));
                setErrors({});
              }}
            >
              {twd ? "改用美金輸入" : "改用台幣輸入"}
            </Button>
          ) : null}
        </div>
        <Field label="名稱（選填）" hint="會出現在通知裡。">
          <input value={d.label} onChange={(e) => set({ label: e.target.value })} autoComplete="off" />
        </Field>
        <Field
          label="第一次通知（接近上限）"
          unit="%"
          required
          error={errors.warn}
          hint={thresholdHint(parseNumber(d.warn), limit, 80, twd ? fx : null)}
        >
          <input
            id="bud-warn"
            value={d.warn}
            onChange={(e) => set({ warn: e.target.value })}
            inputMode="numeric"
            autoComplete="off"
          />
        </Field>
        <Field
          label="第二次通知（快用完）"
          unit="%"
          required
          error={errors.crit}
          hint={thresholdHint(parseNumber(d.crit), limit, 95, twd ? fx : null)}
        >
          <input
            id="bud-crit"
            value={d.crit}
            onChange={(e) => set({ crit: e.target.value })}
            inputMode="numeric"
            autoComplete="off"
          />
        </Field>
      </FieldGrid>
      {scope === "global" ? (
        <Field label="算哪些花費" hint="沒有自己寫程式直接呼叫 Google 雲端的話，兩個選項結果一樣。">
          <select value={d.gcp} onChange={(e) => set({ gcp: e.target.value as "1" | "0" })}>
            <option value="1">經閘道的，加上直接呼叫 Google 雲端的（估算）</option>
            <option value="0">只算經閘道的</option>
          </select>
        </Field>
      ) : null}
    </Dialog>
  );
}
