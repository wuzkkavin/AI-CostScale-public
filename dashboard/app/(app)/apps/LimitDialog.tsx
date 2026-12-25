"use client";

import { useState } from "react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogSubmit,
  Disclosure,
  Field,
  Notice,
  useConfirm,
  useToast,
} from "@/components/ui";
import { friendlyError, otherAmount } from "@/lib/apps-view";
import { formatTaipei, formatTwd, formatUsd } from "@/lib/format";
import { parseNumber } from "@/lib/ui-form";
import { callApi, moneyText, type AppView, type Fx } from "./shared";

type Saved = { usd: number | null; seededSpendUsd: number | null; warning: string | null };

/** 每月硬上限：台幣或美金輸入都可以，存的是美金。 */
export function LimitDialog({
  app,
  fx,
  onSaved,
  onClose,
}: {
  app: AppView;
  fx: Fx;
  onSaved: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const lim = app.limit;
  const current = lim?.hardLimitUsd ?? null;
  // 匯率讀不到時沒辦法把台幣換成要存的美金，只能用美金填。
  const { rate } = fx;
  const [cur, setCur] = useState<"twd" | "usd">(rate == null ? "usd" : "twd");
  const [input, setInput] = useState(
    current == null ? "" : rate == null ? current.toFixed(2) : String(Math.round(current * rate))
  );
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = parseNumber(input);
  // 沒改過數字就用原本存的美金：台幣四捨五入再換回來會差幾分錢。
  const usd =
    !touched && current != null
      ? current
      : cur === "twd"
        ? otherAmount(typed, "twd", rate)
        : typed != null && typed > 0
          ? typed
          : null;
  const other = usd == null || rate == null ? null : cur === "twd" ? usd : usd * rate;
  const otherText =
    other == null
      ? undefined
      : cur === "usd"
        ? `約 NT$${formatTwd(other)}`
        : other < 0.01
          ? "不到 US$0.01"
          : `約 US$${formatUsd(other)}`;
  const month = lim?.monthSpendUsd ?? null;

  function switchTo(next: "twd" | "usd") {
    if (next === cur || rate == null) return;
    if (usd != null) setInput(next === "twd" ? String(Math.round(usd * rate)) : usd.toFixed(2));
    setCur(next);
    setError(null);
  }

  async function put(value: number | null) {
    const data = await callApi<Saved>(`/api/apps/${app.id}/hard-limit`, "PUT", { usd: value });
    if (data.warning) toast.warn(friendlyError(data.warning));
    toast.success(
      value == null
        ? `已解除「${app.name}」的每月硬上限。`
        : `「${app.name}」的每月硬上限是 ${moneyText(data.usd ?? value, rate)}，這個月已用 US$${formatUsd(
            data.seededSpendUsd ?? 0
          )}。`
    );
    onSaved();
  }

  async function save() {
    const problem =
      usd == null
        ? "請填大於 0 的金額。"
        : usd < 0.01
          ? `換算後是 US$${usd.toFixed(4)}，最少要 US$0.01。`
          : usd > 100_000
            ? "最多只能設 US$100,000。"
            : null;
    if (problem) {
      setError(problem);
      document.getElementById("app-limit")?.focus();
      return false;
    }
    await put(usd);
  }

  async function clear() {
    const ok = await confirm({
      title: `解除「${app.name}」的每月硬上限？`,
      body: "解除之後，這個軟體花多少都不會被擋。之後可以再設。",
      confirmLabel: "解除上限",
      danger: true,
      action: () => put(null),
    });
    if (ok) onClose();
  }

  return (
    <Dialog
      title={`「${app.name}」的每月硬上限`}
      onClose={onClose}
      onSubmit={save}
      dirty={touched}
      footer={
        <>
          {current != null || lim?.keyMaxBudgetUsd != null ? (
            <Button
              variant="danger"
              onClick={() => {
                void clear();
              }}
            >
              解除上限
            </Button>
          ) : null}
          <DialogClose />
          <DialogSubmit>儲存上限</DialogSubmit>
        </>
      }
    >
      <p>這個月花到這個金額，閘道就會直接拒絕這個軟體的請求，下個月自動恢復。</p>
      <div className="apps-limit">
        {rate == null ? null : (
          <div className="apps-bar" role="group" aria-label="輸入幣別">
            <Button className="apps-toggle" aria-pressed={cur === "twd"} onClick={() => switchTo("twd")}>
              用台幣輸入
            </Button>
            <Button className="apps-toggle" aria-pressed={cur === "usd"} onClick={() => switchTo("usd")}>
              用美金輸入
            </Button>
          </div>
        )}
        <Field
          label={cur === "twd" ? "每月硬上限，填台幣" : "每月硬上限，填美金"}
          prefix={cur === "twd" ? "NT$" : "US$"}
          unit={otherText}
          required
          error={error}
          hint={
            rate == null
              ? "匯率暫時讀不到，現在只能用美金填，也不顯示台幣。"
              : usd == null
                ? `填了金額，旁邊會顯示約多少${cur === "twd" ? "美金" : "台幣"}。`
                : undefined
          }
        >
          <input
            id="app-limit"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setTouched(true);
              setError(null);
            }}
            inputMode="decimal"
            autoComplete="off"
            placeholder={cur === "twd" ? "例如 300" : "例如 10"}
            data-autofocus
          />
        </Field>
      </div>
      <p>
        本月已用 {month != null ? moneyText(month, rate) : "（暫時讀不到）"}，
        {lim?.budgetResetAt ? `${formatTaipei(lim.budgetResetAt)} 歸零。` : "每月 1 日 00:00（台北時間）歸零。"}
      </p>
      {usd != null && month != null && usd <= month ? (
        <Notice tone="warn" title="這個上限不高於本月已用">
          儲存之後，「{app.name}」的請求會<strong>立刻被拒絕</strong>，直到下個月歸零。
        </Notice>
      ) : null}
      {rate == null ? null : (
        <p className="apps-hint">實際擋下的點是美金數字。台幣是參考值：{fx.note}，匯率變動時台幣會跟著變。</p>
      )}
      <Disclosure title="給工程師">
        <p>
          超過上限時收到 HTTP 429，內容是 <code className="apps-mono">budget_exceeded</code>。程式若遇到 429
          會自動重試，要把這一種當成不可重試，否則會一直重打。
        </p>
      </Disclosure>
    </Dialog>
  );
}
