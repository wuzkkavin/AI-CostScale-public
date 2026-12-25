"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button";
import { dialogOpenedAt, useTopDialog } from "./Dialog";
import { Notice, type NoticeTone } from "./Notice";

export type ToastItem = { id: number; at: number; tone: NoticeTone; text: React.ReactNode };

/** 成功與資訊幾毫秒後消失；警告與錯誤留到使用者關閉。 */
const TOAST_MS = 5000;

const isSticky = (tone: NoticeTone) => tone === "error" || tone === "warn";

/**
 * 提示的顯示區。有對話框開著時掛進對話框裡，才不會被背景蓋住；
 * 在對話框裡排在最下面、佔自己的空間（ui.css），不會蓋住標題與欄位。
 */
export function ToastRegion({ items, onRemove }: { items: ToastItem[]; onRemove: (id: number) => void }) {
  const dialog = useTopDialog();
  const [host, setHost] = useState<HTMLElement | null>(null);
  // 打開新的對話框代表已經在做下一件事：先前的成功與說明收掉，注意與錯誤留著。
  const dropOld = useEffectEvent((el: HTMLDialogElement) => {
    const since = dialogOpenedAt(el);
    for (const t of items) if (!isSticky(t.tone) && t.at < since) onRemove(t.id);
  });
  useEffect(() => {
    if (dialog) dropOld(dialog);
  }, [dialog]);
  // 顯示區要先存在、內容後放進去，螢幕閱讀器才會念。
  useEffect(() => {
    const t = setTimeout(() => setHost(dialog ?? document.body), 30);
    return () => clearTimeout(t);
  }, [dialog]);
  const target = dialog ?? (typeof document === "undefined" ? null : host && document.body);
  if (!target) return null;
  return createPortal(
    <div className="ui-toasts" role="region" aria-label="操作結果" aria-live="polite">
      {host === target ? items.map((t) => <ToastCard key={t.id} item={t} onRemove={onRemove} />) : null}
    </div>,
    target
  );
}

function ToastCard({ item, onRemove }: { item: ToastItem; onRemove: (id: number) => void }) {
  const [hold, setHold] = useState(false);
  const sticky = isSticky(item.tone);
  useEffect(() => {
    if (sticky || hold) return;
    // 對話框開關會讓提示重新掛載，所以從出現的時間點算，不重新計時。
    const t = setTimeout(() => onRemove(item.id), Math.max(1000, item.at + TOAST_MS - Date.now()));
    return () => clearTimeout(t);
  }, [sticky, hold, item.id, item.at, onRemove]);

  return (
    <div
      className="ui-toast"
      onMouseEnter={() => setHold(true)}
      onMouseLeave={() => setHold(false)}
      onFocus={() => setHold(true)}
      onBlur={() => setHold(false)}
    >
      <Notice
        tone={item.tone}
        action={
          <Button variant="text" size="sm" onClick={() => onRemove(item.id)}>
            關閉
          </Button>
        }
      >
        {item.text}
      </Notice>
    </div>
  );
}
