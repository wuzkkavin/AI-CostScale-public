"use client";

import { Button } from "@/components/ui";
import { isStale, noSpendText, openHref, spendLines, statusLabel, type CardData } from "@/lib/board-view";
import { isHttpUrl } from "@/lib/http-url";
import { periodText } from "@/lib/period-text";

/** 幣別符號和數字之間不留空格，和其他頁一致。 */
export const money = (text: string) => text.replace(/^NT\$\s+/, "NT$$");

export function StatusTags({ p }: { p: CardData }) {
  return (
    <p className="pb-tags">
      <span className={`pb-status pb-status-${p.status}`}>{statusLabel(p.status)}</span>
      {p.reactivated ? <span className="pb-tag pb-tag-warn">已重啟</span> : null}
      {isStale(p) ? <span className="pb-tag pb-tag-warn">停滯 {p.staleDays} 天</span> : null}
      {p.source === "draft" ? <span className="pb-tag">手動建立</span> : null}
    </p>
  );
}

/** 卡片只放最重要的三件事：名稱、狀態、這段期間花費。其餘按「詳細」看。 */
export default function BoardCard({
  p,
  periodLabel,
  spendFailed,
  onOpen,
  onMove,
}: {
  p: CardData;
  periodLabel: string;
  spendFailed: boolean;
  onOpen: () => void;
  onMove: () => void;
}) {
  const lines = spendLines(p);
  // 沒有資料夾的雲端專案，主要動作是打開第一個連結。
  const link = p.path ? null : p.links.find((l) => isHttpUrl(l.url));
  const badLink = !p.path && !link && p.links.some((l) => l.url);
  return (
    <li className={`pb-card pb-card-${p.status}`}>
      <h2 className="pb-title">{p.title}</h2>
      <StatusTags p={p} />
      <div className="pb-spend">
        <span>{periodText(periodLabel)}花費</span>
        {spendFailed ? (
          <strong className="pb-bad">讀取失敗</strong>
        ) : lines.length > 0 ? (
          lines.map((l) => (
            <strong key={l.label}>
              {money(l.text)}
              <small>{l.label}</small>
            </strong>
          ))
        ) : (
          <em>{noSpendText(p)}</em>
        )}
      </div>
      {p.summary ? <p className="pb-summary">{p.summary}</p> : null}
      <p className="pb-meta">
        {p.category || "未分類"}
        {p.updatedAt ? `，${p.updatedAt} 更新` : ""}
      </p>
      <div className="pb-actions">
        <Button size="sm" className="pb-more" aria-label={`詳細：${p.title}`} onClick={onOpen}>
          詳細
        </Button>
        <Button size="sm" aria-label={`移動：${p.title}`} onClick={onMove}>
          移動
        </Button>
        {p.path ? (
          <a className="ui-btn ui-btn-default ui-btn-sm" href={openHref(p)} aria-label={`開啟資料夾：${p.title}`}>
            開啟
          </a>
        ) : link ? (
          <a className="ui-btn ui-btn-default ui-btn-sm pb-link" href={link.url} target="_blank" rel="noreferrer">
            <span>{link.label || "開啟連結"}</span>
          </a>
        ) : null}
      </div>
      {badLink ? <p className="pb-note">這張卡片的網址不能點，按「詳細」看內容。</p> : null}
    </li>
  );
}
