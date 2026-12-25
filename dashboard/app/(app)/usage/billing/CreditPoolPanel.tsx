"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CreditPoolStatus, CreditSource } from "@/lib/db";
import { formatTaipei } from "@/lib/format";
import { isHttpUrl } from "@/lib/http-url";
import { twdText } from "@/lib/usage-view";
import { Button, DataState, useConfirm, useFormDialog, useToast } from "@/components/ui";

const LEVEL: Record<CreditPoolStatus["level"], { text: string; cls: string }> = {
  ok: { text: "足夠", cls: "usage-good" },
  low: { text: "快用完，該換帳號", cls: "usage-bad" },
  empty: { text: "已用完", cls: "usage-bad" },
  unknown: { text: "算不出來", cls: "usage-warn" },
};

function twd(n: number | null): string {
  return n === null ? "—" : `NT$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 失敗時丟出錯誤，對話框才會留著並顯示原因。 */
async function post(id: number | null, payload: Record<string, unknown>) {
  const res = await fetch("/api/credit-pools", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(id === null ? payload : { id, ...payload }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `儲存失敗（${res.status}）`);
}

type Source = CreditSource & { name: string };

export default function CreditPoolPanel({
  pools,
  sources,
  failed,
}: {
  pools: CreditPoolStatus[];
  /** 已經接上的帳單。null＝讀不到。 */
  sources: Source[] | null;
  failed: boolean;
}) {
  const free = sources?.filter((s) => !s.used) ?? [];
  // 三種不能登記的情況各講各的：讀不到、還沒接帳單、每一份都登記過。
  const why =
    sources === null
      ? "暫時讀不到帳單來源，現在不能登記。請重新整理。"
      : sources.length === 0
        ? "要先接上 Google 帳單，才能登記贈金帳號。"
        : "接上的帳單都登記過了。要再加一個帳號，先把它的帳單接進來。";
  return (
    <section className="block tight" id="credits">
      <div className="panel">
        <div className="usage-head">
          <h2 className="panel-title">贈金餘額（估算）</h2>
          {pools.length > 0 ? <p>從你上次核對的餘額往下扣。新發的贈金要按「補記贈金」，不然會越算越少。</p> : null}
          {!failed && pools.length > 0 && free.length > 0 ? <AddPool sources={free} /> : null}
        </div>
        {failed ? (
          <DataState kind="error" what="贈金餘額" />
        ) : pools.length === 0 ? (
          <DataState
            kind="empty"
            title="還沒有登記贈金帳號"
            action={free.length > 0 ? <AddPool sources={free} /> : null}
            link={{ href: "/manual#credit-register", label: "看說明頁怎麼登記" }}
          >
            {`Google Cloud 有送贈金的話，登記之後這裡會算出還剩多少，快用完時通知你。沒有贈金可以不用理會。${free.length === 0 ? why : ""}`}
          </DataState>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="贈金餘額">
            <table className="ledger usage-table">
              <thead>
                <tr>
                  <th>帳號</th>
                  <th>狀態</th>
                  <th className="usage-num">還剩（估算）</th>
                  <th>設定</th>
                </tr>
              </thead>
              <tbody>
                {pools.map((p) => (
                  <PoolRow key={p.id} pool={p} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!failed && pools.length > 0 && free.length === 0 ? (
          <p className="usage-below">
            {why}做法看<Link href="/manual#credit-register">登記贈金帳號</Link>。
          </p>
        ) : null}
      </div>
    </section>
  );
}

function AddPool({ sources }: { sources: Source[] }) {
  const router = useRouter();
  const ask = useFormDialog();
  const toast = useToast();

  async function add() {
    const ok = await ask({
      title: "登記贈金帳號",
      body: "打開 Google 控制台的「抵免額」頁，照上面的數字填。儲存後從今天開始往下扣。",
      submitLabel: "登記帳號",
      fields: [
        { name: "label", label: "帳號名稱", type: "text", required: true, placeholder: "例如 公司帳號", hint: "填你認得的名字。" },
        {
          name: "source",
          label: "這個帳號的帳單",
          type: "select",
          required: true,
          options: sources.map((s) => ({
            value: s.source,
            label: `${s.name}${s.dataThrough ? `（資料到 ${s.dataThrough}）` : "（還沒有資料）"}`,
          })),
          hint: "選錯會扣到別的帳號的花費。只列出還沒登記過的。",
        },
        {
          name: "balance",
          label: "剩餘的抵免額合計",
          type: "number",
          prefix: "NT$",
          min: 0,
          required: true,
          hint: "狀態是「可使用」的每一筆，「剩餘的抵免額」加起來。",
        },
        {
          name: "warn",
          label: "剩多少要提醒",
          type: "number",
          prefix: "NT$",
          min: 0,
          required: true,
          defaultValue: 300,
          hint: "低於這個數字會寄一封信，網站上方也會出現待處理事項。",
        },
        {
          name: "consoleUrl",
          label: "抵免額頁的網址（選填）",
          type: "text",
          placeholder: "https://console.cloud.google.com/billing/…",
          hint: "填了之後，這一區會多一個「開啟控制台」按鈕。",
          validate: (v) => (v === "" || isHttpUrl(String(v)) ? null : "網址要用 https:// 開頭，或留空。"),
        },
      ],
      onSubmit: (v) => post(null, { action: "create", ...v }),
    });
    if (!ok) return;
    toast.success("贈金帳號已登記，從今天開始算");
    router.refresh();
  }

  return <Button onClick={() => void add()}>登記贈金帳號</Button>;
}

function PoolRow({ pool: p }: { pool: CreditPoolStatus }) {
  const router = useRouter();
  const ask = useFormDialog();
  const confirm = useConfirm();
  const toast = useToast();
  const level = LEVEL[p.level];
  const alerting = p.enabled && (p.level === "low" || p.level === "empty");

  async function calibrate() {
    const ok = await ask({
      title: `校正「${p.label}」的餘額`,
      body: "打開 Google 控制台的「抵免額」頁，把狀態是「可使用」的每一筆「剩餘的抵免額」加起來填進來。儲存後從今天重新起算，已經發過的提醒也會清掉。",
      submitLabel: "儲存餘額",
      fields: [
        {
          name: "balance",
          label: "剩餘的抵免額合計",
          type: "number",
          prefix: "NT$",
          min: 0,
          required: true,
          defaultValue: p.estimateTwd !== null ? Math.max(p.estimateTwd, 0).toFixed(2) : "",
          hint: "例如 1739.16",
        },
      ],
      onSubmit: (v) => post(p.id, { action: "calibrate", balance: v.balance }),
    });
    if (!ok) return;
    toast.success("餘額已校正，從今天重新起算");
    router.refresh();
  }

  async function addGrant() {
    const ok = await ask({
      title: `補記「${p.label}」的新贈金`,
      body: "Google 每發一筆新的贈金就記一次。兩個數字都在控制台的「抵免額」頁上。",
      submitLabel: "記下這筆贈金",
      fields: [
        {
          name: "date",
          label: "開始日期",
          type: "date",
          required: true,
          defaultValue: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" }),
          hint: `早於 ${p.anchorDay}（上次核對的日子）的贈金不會加進餘額。`,
        },
        {
          name: "amount",
          label: "原始值",
          type: "number",
          prefix: "NT$",
          required: true,
          validate: (v) => (Number(v) > 0 ? null : "金額要大於 0。"),
        },
      ],
      onSubmit: (v) => post(p.id, { action: "grant", date: v.date, amount: v.amount }),
    });
    if (!ok) return;
    toast.success("新贈金已記下");
    router.refresh();
  }

  async function editWarn() {
    const ok = await ask({
      title: `「${p.label}」剩多少要提醒`,
      body: "餘額低於這個數字時會寄一封信，網站上方也會出現待處理事項。",
      submitLabel: "儲存警示線",
      fields: [
        { name: "warn", label: "警示線", type: "number", prefix: "NT$", min: 0, required: true, defaultValue: p.warnBelowTwd },
      ],
      onSubmit: (v) => post(p.id, { action: "warn", warn: v.warn }),
    });
    if (!ok) return;
    toast.success("警示線已更新");
    router.refresh();
  }

  async function toggle() {
    if (p.enabled) {
      const ok = await confirm({
        title: `停用「${p.label}」的提醒？`,
        body: "停用後餘額再低也不會寄信、不會出現在待處理事項。這一列與數字都會留著，之後可以重新啟用。適合已經換到別的帳號、這個不再使用的時候。",
        confirmLabel: "停用提醒",
        action: () => post(p.id, { action: "enable", enabled: false }),
      });
      if (!ok) return;
      toast.success("提醒已停用");
    } else {
      try {
        await post(p.id, { action: "enable", enabled: true });
      } catch (e) {
        toast.error(e instanceof TypeError ? "連不上 AI CostScale，提醒沒有啟用。請再按一次。" : (e as Error).message);
        return;
      }
      toast.success("提醒已重新啟用");
    }
    router.refresh();
  }

  return (
    <tr className={!p.enabled ? "row-nodata" : alerting ? "row-flagged" : undefined}>
      <td>
        <strong>{p.label}</strong>
        {p.consoleUrl && !isHttpUrl(p.consoleUrl) ? (
          <small className="usage-url">控制台網址不能開：{p.consoleUrl}</small>
        ) : null}
        <small>
          {p.anchorDay} 核對時 {twd(p.anchorBalanceTwd)}
          {p.grantsTwd > 0 ? `，補記 ${twd(p.grantsTwd)}` : ""}，之後用掉 {twd(p.usedTwd)}
        </small>
        <small>
          {p.dataThrough ? `帳單資料到 ${p.dataThrough}` : "還沒有帳單資料"}
          {p.dailyBurnTwd !== null ? `，最近每天約 ${twdText(p.dailyBurnTwd)}` : ""}
          {p.daysLeft !== null ? `，約 ${p.daysLeft} 天後低於警示線` : ""}
        </small>
      </td>
      <td data-label="狀態">
        <span>
          <span className={p.enabled ? level.cls : undefined}>{p.enabled ? level.text : "提醒已停用"}</span>
          <small>警示線 {twdText(p.warnBelowTwd)}</small>
          {p.alertedAt ? (
            <small>
              {formatTaipei(p.alertedAt)} 已通知{p.alertError ? `，但寄信失敗：${p.alertError}` : ""}
            </small>
          ) : null}
        </span>
      </td>
      <td className="usage-num" data-label="還剩（估算）"><strong>{twd(p.estimateTwd)}</strong></td>
      <td>
        <div className="usage-actions">
          <Button size="sm" onClick={() => { calibrate(); }}>校正</Button>
          <Button size="sm" onClick={() => { addGrant(); }}>補記贈金</Button>
          <Button size="sm" onClick={() => { editWarn(); }}>警示線</Button>
          <Button size="sm" onClick={() => (p.enabled ? void toggle() : toggle())}>{p.enabled ? "停用提醒" : "重新啟用"}</Button>
          {isHttpUrl(p.consoleUrl) ? (
            <a className="ui-btn ui-btn-text ui-btn-sm" href={p.consoleUrl} target="_blank" rel="noopener noreferrer">
              開啟控制台
            </a>
          ) : null}
        </div>
      </td>
    </tr>
  );
}
