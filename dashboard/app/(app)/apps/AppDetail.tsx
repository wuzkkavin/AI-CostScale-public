"use client";

import { Button, Disclosure, Notice } from "@/components/ui";
import { limitState, modelCountText, modelState, type AppIssue } from "@/lib/apps-view";
import { formatTaipei } from "@/lib/format";
import { subLabel } from "@/lib/key-models";
import { moneyText, type AppView, type Fx, type Gateway } from "./shared";

export type DetailAction = "limit" | "models" | "subs" | "meta" | "rotate" | "archive" | "resync";

/** 一個軟體的詳細：先列要處理的事，再依主題分組，每組一顆按鈕。 */
export function AppDetail({
  app,
  issues,
  gateway,
  fx,
  resyncing,
  onAction,
}: {
  app: AppView;
  issues: AppIssue[];
  gateway: Gateway;
  fx: Fx;
  /** 重新同步一次處理全部軟體，所以每一顆「重新同步」一起顯示執行中。 */
  resyncing: boolean;
  onAction: (action: DetailAction) => unknown;
}) {
  const { limit, models, sub } = app;
  const lim = limit ? limitState(limit) : null;
  const ms = models ? modelState(models, gateway.models) : null;
  const unread = <span className="apps-unread">暫時讀不到</span>;
  const empty = <span className="apps-unread">未填</span>;

  return (
    <div className="apps-detail">
      {issues.map((i) => (
        <Notice
          key={i.label}
          tone={i.tone}
          title={i.label}
          action={
            i.resync ? (
              <Button size="sm" loading={resyncing} loadingLabel="同步中…" onClick={() => onAction("resync")}>
                重新同步
              </Button>
            ) : undefined
          }
        >
          {i.text}
          {i.raw ? (
            <details className="apps-raw">
              <summary>給工程師</summary>
              <code className="apps-mono">{i.raw}</code>
            </details>
          ) : null}
        </Notice>
      ))}

      <div className="apps-groups">
        <section>
          <h4>每月硬上限</h4>
          <dl>
            <dt>上限</dt>
            <dd>
              {!lim ? unread : lim.kind === "none" ? "沒有設，花多少都不會擋" : moneyText(lim.limit, fx.rate)}
            </dd>
            <dt>本月已用</dt>
            <dd>
              {lim?.used != null ? moneyText(lim.used, fx.rate) : unread}
              {lim?.kind === "set" && lim.pct != null ? `，${lim.pct.toFixed(0)}%` : ""}
            </dd>
            {lim?.kind === "set" && limit?.budgetResetAt ? (
              <>
                <dt>歸零時間</dt>
                <dd>{formatTaipei(limit.budgetResetAt)}</dd>
              </>
            ) : null}
            {/* 固定顯示：儲存時閘道斷線的訊息會請人來核對這一列。 */}
            {limit && app.hasKey ? (
              <>
                <dt>閘道上的上限</dt>
                <dd>{limit.keyMaxBudgetUsd == null ? "沒有設" : moneyText(limit.keyMaxBudgetUsd, fx.rate)}</dd>
              </>
            ) : null}
          </dl>
          <Button size="sm" disabledReason={lim ? null : "暫時讀不到上限，請重新整理這一頁。"} onClick={() => onAction("limit")}>
            {lim?.kind === "set" ? "調整每月硬上限" : "設定每月硬上限"}
          </Button>
        </section>

        <section>
          <h4>可用模型</h4>
          <dl>
            <dt>數量</dt>
            <dd>{ms ? modelCountText(ms) : unread}</dd>
            {ms && ms.wildcards.length > 0 ? (
              <>
                <dt>萬用名稱</dt>
                <dd>
                  <code className="apps-mono">{ms.wildcards.join("、")}</code>
                </dd>
              </>
            ) : null}
            <dt>預設模型</dt>
            <dd>{!models ? unread : models.defaultModel ? <code className="apps-mono">{models.defaultModel}</code> : "不指定"}</dd>
            <dt>Vertex 直通</dt>
            <dd>{!sub ? unread : sub.vertexPassthrough ? "已開放" : "沒有開放"}</dd>
          </dl>
          {ms && ms.names.length > 0 ? (
            <Disclosure title="看模型名稱" hint="填進軟體的就是這些名字">
              <ul className="apps-names">
                {ms.names.map((m) => (
                  <li key={m}>
                    <code className="apps-mono">{m}</code>
                    {gateway.notes[m] ? <span>{gateway.notes[m]}</span> : null}
                  </li>
                ))}
              </ul>
            </Disclosure>
          ) : null}
          <Button size="sm" onClick={() => onAction("models")}>
            設定可用模型
          </Button>
        </section>

        <section>
          <h4>訂閱額度</h4>
          <dl>
            <dt>已開放</dt>
            <dd>{!sub ? unread : sub.subs.length > 0 ? sub.subs.map(subLabel).join("、") : "沒有，只走付費或免費額度"}</dd>
          </dl>
          <Button size="sm" disabledReason={sub ? null : "暫時讀不到設定，請重新整理這一頁。"} onClick={() => onAction("subs")}>
            設定訂閱額度
          </Button>
        </section>

        <section>
          <h4>資料與對應</h4>
          <dl>
            <dt>描述</dt>
            <dd>{app.description?.trim() || empty}</dd>
            <dt>備註</dt>
            <dd>{sub ? sub.note || empty : unread}</dd>
            <dt>複查日</dt>
            <dd>{sub ? sub.reviewAt || empty : unread}</dd>
            <dt>看板名</dt>
            <dd>{sub ? sub.boardName || <>{empty}，專案看板上不會顯示花費</> : unread}</dd>
            <dt>帳單標籤</dt>
            <dd>{sub ? sub.billingIds.join("、") || <>{empty}，GCP 帳單對不到這個軟體</> : unread}</dd>
          </dl>
          <Button size="sm" disabledReason={sub ? null : "暫時讀不到資料，請重新整理這一頁。"} onClick={() => onAction("meta")}>
            編輯資料
          </Button>
        </section>

        <section>
          <h4>金鑰</h4>
          <dl>
            <dt>末四碼</dt>
            <dd>
              <code className="apps-mono">{app.keyTail}</code>
            </dd>
            <dt>新增時間</dt>
            <dd>{formatTaipei(app.createdAt)}</dd>
          </dl>
          <p className="apps-hint">金鑰弄丟或外流時，重新簽發一把。</p>
          <Button size="sm" onClick={() => onAction("rotate")}>
            重新簽發金鑰
          </Button>
        </section>

        <section>
          <h4>不再使用</h4>
          <p className="apps-hint">封存會讓金鑰永久失效，過去的花費紀錄會留著。</p>
          <Button size="sm" variant="danger" onClick={() => onAction("archive")}>
            封存這個軟體
          </Button>
        </section>
      </div>
    </div>
  );
}
