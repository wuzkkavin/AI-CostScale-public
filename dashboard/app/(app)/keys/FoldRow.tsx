"use client";

import { createContext, useContext, useState } from "react";
import { matchesQuery } from "@/lib/keys-search";

/** 模型搜尋框目前的內容。沒有搜尋框的表格拿到空字串，全部照列。 */
export const QueryContext = createContext("");

/**
 * 表格的一列。平板與手機只露出重點欄位，加了 `keys-fold` 的內容收進「詳細」；
 * 寬螢幕全部照常顯示，「詳細」按鈕不出現（樣式在 keys.css）。
 */
export function FoldRow({ name, search, children }: { name: string; search?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const query = useContext(QueryContext);
  if (search !== undefined && !matchesQuery(query, search)) return null;
  return (
    <tr className="keys-row" data-open={open}>
      {children}
      <td className="keys-toggle">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          詳細<span className="ui-sr">：{name}</span>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </td>
    </tr>
  );
}

/** 分類標題列。底下沒有任何一列符合搜尋時跟著消失。 */
export function GroupRow({ items, children }: { items: string[]; children: React.ReactNode }) {
  const query = useContext(QueryContext);
  if (!items.some((t) => matchesQuery(query, t))) return null;
  return <tr className="keys-group">{children}</tr>;
}
