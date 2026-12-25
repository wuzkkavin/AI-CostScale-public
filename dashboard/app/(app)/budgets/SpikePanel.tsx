"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SpikeStatus } from "@/lib/db";
import { Button, DataState, Disclosure, useFormDialog, useToast } from "@/components/ui";
import { changedFields } from "@/lib/changed-fields";
import { formatTwd, formatUsd } from "@/lib/format";
import { sendJson } from "@/lib/subs-send";

/**
 * 單日花費暴增。只列今天或前 7 天有花錢的軟體。
 * status 是 null 代表讀不到，不可以當成「今天沒有暴增」。
 */
export default function SpikePanel({
  status,
  autoCheck,
  fx,
}: {
  status: SpikeStatus | null;
  /** 主機的定時檢查有沒有啟用。沒啟用時只有畫面上的提醒，不會寄信。 */
  autoCheck: boolean;
  fx: number | null;
}) {
  const router = useRouter();
  const ask = useFormDialog();
  const toast = useToast();

  async function edit(s: SpikeStatus) {
    let changed = true;
    const saved = await ask({
      title: "調整暴增通知的門檻",
      body: `兩個條件都符合才會通知。${autoCheck ? "改完從下一次整點檢查開始算。" : ""}`,
      submitLabel: "儲存門檻",
      fields: [
        {
          name: "multiplier",
          label: "今天花到平常的幾倍",
          type: "number",
          unit: "倍",
          max: 100,
          required: true,
          defaultValue: s.multiplier,
          hint: "填 3 的意思是：今天花的錢，到了前 7 天每日平均的 3 倍就通知。",
          validate: (v) => (Number(v) > 1 ? null : "要大於 1，不然每天都會通知。"),
        },
        {
          name: "minUsd",
          label: "而且今天至少花到",
          type: "number",
          prefix: "US$",
          required: true,
          defaultValue: s.minUsd,
          hint: "填 0.5 的意思是：今天花不到 US$0.50 就不通知。平常幾乎不花錢的軟體，才不會花一點點就響。",
          validate: (v) => (Number(v) > 0 ? null : "要大於 0。"),
        },
      ],
      onSubmit: async (v) => {
        const send = changedFields({ multiplier: s.multiplier, minUsd: s.minUsd }, v);
        changed = Object.keys(send).length > 0;
        if (changed) await sendJson("/api/spike-settings", "POST", send);
      },
    });
    if (!saved) return;
    if (!changed) {
      toast.info("沒有改任何欄位，維持原樣。");
      return;
    }
    toast.success("暴增通知的門檻已更新。");
    router.refresh();
  }

  const active = status?.rows.filter((r) => r.todayUsd > 0 || r.baselineUsd > 0) ?? [];

  return (
    <section className="block tight" id="spike">
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">單日暴增</h2>
          <span className="bud-kind">只通知，不會擋</span>
          <span className="spacer" />
          {status ? (
            <Button
              size="sm"
              onClick={() => {
                void edit(status);
              }}
            >
              調整門檻
            </Button>
          ) : null}
        </div>
        {!status ? (
          <DataState kind="error" what="今天的花費比較">
            讀不到不代表今天沒有暴增。
          </DataState>
        ) : (
          <>
            <p className="bud-sub bud-lead">
              今天花到平常（前 7 天每日平均）的 <strong>{status.multiplier} 倍</strong>，而且至少{" "}
              <strong>US${formatUsd(status.minUsd)}</strong>，就會通知你。
            </p>
            {active.length === 0 ? (
              <DataState kind="empty" title="最近沒有花費可以比較">
                今天與前 7 天都沒有軟體經閘道花錢。有花費之後，這裡會列出每個軟體今天跟平常的差別。
              </DataState>
            ) : (
              <ul className="bud-list">
                {active.map((r) => (
                  <li key={r.appId} className="bud-row">
                    <div className="bud-main">
                      <h3 className="bud-name">
                        {r.name} <span className={r.spiking ? "k-over" : "k-free"}>{r.spiking ? "暴增" : "正常"}</span>
                      </h3>
                      <p>
                        {r.ratio !== null
                          ? `是平常的 ${r.ratio.toFixed(1)} 倍`
                          : r.todayUsd > 0
                            ? "前 7 天沒花錢，無法算倍數"
                            : "今天還沒花錢"}
                        {r.alerted ? "，今天已通知過" : ""}
                      </p>
                    </div>
                    <div className="bud-money">
                      <p className="bud-amt">今天 <span className="num">US${formatUsd(r.todayUsd)}</span></p>
                      <p>
                        平常每天 US${formatUsd(r.baselineUsd)}
                        {fx ? `（約 NT$${formatTwd(r.baselineUsd * fx)}）` : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Disclosure title="收到暴增通知該怎麼辦？">
              <p>先到「用量明細」看那個軟體今天用了哪個模型、用了幾次。要立刻止血，到「軟體」頁替它設「每月硬上限」。</p>
              <p>
                {autoCheck ? (
                  "每小時檢查一次，同一個軟體一天最多寄一封信。"
                ) : (
                  <>
                    還沒啟用自動檢查，暴增時不會寄信，只會出現在頁面上方的待處理事項。要設定什麼，看<Link href="/settings">「設定」</Link>的「定時檢查的通行碼」。
                  </>
                )}
                只算經閘道的花費，直接呼叫 Google 雲端的與訂閱額度不在裡面。
              </p>
            </Disclosure>
          </>
        )}
      </div>
    </section>
  );
}
