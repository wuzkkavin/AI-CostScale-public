"use client";

import { Fragment, useState } from "react";
import { Button } from "@/components/ui";
import type { RequestFailure } from "@/lib/failure-reason";

/** 全部在伺服器端轉成文字再傳進來，兩邊畫出來的日期與數字才會一樣。 */
export type RequestRow = {
  id: string;
  at: string;
  app: string;
  /** 閘道上的模型名稱 */
  name: string;
  /** 真正打到的模型 */
  model: string;
  status: string;
  failed: boolean;
  input: string;
  output: string;
  thinking: string;
  cost: string;
  tags: string;
  agent: string;
  /** 失敗的原因，伺服器端已遮好金鑰、位址與信箱；成功的是 null */
  failure: RequestFailure | null;
};

/** 逐筆紀錄：一列一筆，其餘欄位按「詳細」展開。手機上同一份表格排成卡片。 */
export default function RequestTable({ rows, sort }: { rows: RequestRow[]; sort: "time" | "spend" }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label="逐筆請求紀錄">
      <table className="ledger usage-table req-table">
        <thead>
          <tr>
            <th aria-sort={sort === "time" ? "descending" : undefined}>時間</th>
            <th>軟體</th>
            <th>模型名稱</th>
            <th>結果</th>
            <th className="req-tokens usage-num">輸入／輸出 token</th>
            <th className="usage-num" aria-sort={sort === "spend" ? "descending" : undefined}>花費（實際計費）</th>
            <th><span className="ui-sr">詳細</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const shown = open.has(r.id);
            return (
              <Fragment key={r.id}>
                <tr className={`req-row${r.failed ? " row-flagged" : ""}${shown ? " req-open" : ""}`}>
                  <td className="req-at">{r.at}</td>
                  <td className="req-app">{r.app}</td>
                  <td className="req-model">{r.name}</td>
                  <td className={`req-status ${r.failed ? "usage-bad" : "usage-good"}`}>{r.status}</td>
                  <td className="req-tokens usage-num">{r.input}／{r.output}</td>
                  <td className="req-cost usage-num">{r.cost}</td>
                  <td className="req-more">
                    <Button
                      size="sm"
                      variant="text"
                      aria-expanded={shown}
                      aria-label={`${shown ? "收起" : "詳細"}：${r.at} ${r.app}`}
                      onClick={() => toggle(r.id)}
                    >
                      {shown ? "收起" : "詳細"}
                    </Button>
                  </td>
                </tr>
                {shown ? (
                  <tr className="req-detail">
                    <td colSpan={7}>
                      <dl>
                        {r.failed && r.failure ? (
                          <>
                            <div className="req-wide">
                              <dt>失敗原因</dt>
                              <dd><strong>{r.failure.reason}</strong></dd>
                            </div>
                            <div><dt>原始代碼</dt><dd>{r.failure.code || "（沒有記錄）"}</dd></div>
                            <div className="req-wide req-raw">
                              <dt>原始訊息（金鑰、位址、信箱已遮住）</dt>
                              <dd>{r.failure.message || "（沒有記錄）"}</dd>
                            </div>
                          </>
                        ) : null}
                        <div><dt>實際模型</dt><dd>{r.model}</dd></div>
                        <div><dt>輸入 token</dt><dd>{r.input}</dd></div>
                        <div><dt>輸出 token</dt><dd>{r.output}</dd></div>
                        <div><dt>其中思考</dt><dd>{r.thinking}</dd></div>
                        <div><dt>標籤</dt><dd>{r.tags}</dd></div>
                        <div><dt>呼叫的程式</dt><dd>{r.agent}</dd></div>
                      </dl>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
