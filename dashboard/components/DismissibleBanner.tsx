"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";

/**
 * 可以按「知道了」收起來的提醒橫幅（2026-11-30）。
 *
 * 收起來不是永久關掉：記下「收起時每一項有多嚴重」，之後只要
 *   - 換了期間（預算換月、暴增換日），或
 *   - 有任何一項比收起時更嚴重（例如接近上限 → 嚴重 → 超標），或
 *   - 冒出收起時沒有的新項目（例如換別的軟體暴增），
 * 就再出現。這樣看過的不會一直擋在每一頁最上方，真正變糟時也不會被漏掉。
 *
 * 只記在這台瀏覽器（localStorage）。讀寫失敗（無痕、被封鎖）時照常顯示，寧可多看到一次也不要漏掉。
 */

export type BannerItem = { id: string; rank: number };

type Stored = { period: string; ranks: Record<string, number> };

const SERVER = "\u0000server";
const CHANGE_EVENT = "costscale-banner-dismiss";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseStored(raw: string | null): Stored | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Stored;
    if (typeof v?.period !== "string" || typeof v?.ranks !== "object" || v.ranks === null) return null;
    return v;
  } catch {
    return null;
  }
}

function readStored(key: string): Stored | null {
  return parseStored(readRaw(key));
}

/** 匯出給測試用：依收起時的紀錄判斷現在要不要顯示。 */
export function shouldShow(stored: Stored | null, period: string, items: BannerItem[]): boolean {
  if (!stored || stored.period !== period) return true;
  return items.some((it) => it.rank > (stored.ranks[it.id] ?? -1));
}

export default function DismissibleBanner({
  storageKey,
  period,
  items,
  className,
  hint,
  children,
}: {
  storageKey: string;
  period: string;
  items: BannerItem[];
  className: string;
  /** 滑鼠移到按鈕上的說明：收起後什麼時候會再出現。 */
  hint: string;
  children: ReactNode;
}) {
  // 伺服器端與水合當下讀不到瀏覽器紀錄，先不畫，避免已收起的橫幅閃一下又消失。
  const raw = useSyncExternalStore(subscribe, () => readRaw(storageKey), () => SERVER);
  // 寫不進 localStorage 時，至少這次畫面上收起來。記下收起時的內容，
  // 橫幅放在共用版面裡、換頁不會重建，內容變了（更嚴重、換日）就要再出現。
  const sig = `${period}|${items.map((i) => `${i.id}:${i.rank}`).join(",")}`;
  const [closedSig, setClosedSig] = useState<string | null>(null);

  if (raw === SERVER || closedSig === sig) return null;
  if (!shouldShow(parseStored(raw), period, items)) return null;

  const dismiss = () => {
    const prev = readStored(storageKey);
    const ranks: Record<string, number> = prev && prev.period === period ? { ...prev.ranks } : {};
    for (const it of items) ranks[it.id] = Math.max(ranks[it.id] ?? -1, it.rank);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ period, ranks } satisfies Stored));
      window.dispatchEvent(new Event(CHANGE_EVENT));
    } catch {
      // 存不了也照樣收起這一次；重新整理後會再出現。
    }
    setClosedSig(sig);
  };

  return (
    <div className={className} role="status">
      {children}
      <button type="button" className="budget-banner-dismiss" onClick={dismiss} title={hint}>
        知道了
      </button>
    </div>
  );
}
