"use client";

import { useState } from "react";
import { Button, DataState, Disclosure, Field } from "@/components/ui";
import { matchesQuery } from "@/lib/keys-search";
import { QueryContext } from "./FoldRow";

/** 模型的搜尋框，包住一般模型表與收合的訂閱模型表，兩張一起過濾。 */
export default function ModelSearch({
  mainItems,
  subItems,
  main,
  subscription,
}: {
  /** 每一列可以被搜尋的文字：模型名稱加實際模型。 */
  mainItems: string[];
  subItems: string[];
  main: React.ReactNode;
  subscription: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [subOpen, setSubOpen] = useState(false);
  const q = query.trim();
  const mainHits = mainItems.filter((t) => matchesQuery(q, t)).length;
  const subHits = subItems.filter((t) => matchesQuery(q, t)).length;

  function change(next: string) {
    setQuery(next);
    // 找到的在訂閱那一區就直接打開，不然看起來像沒找到。
    const n = next.trim();
    setSubOpen(n !== "" && subItems.some((t) => matchesQuery(n, t)));
  }

  return (
    <QueryContext value={q}>
      <div className="keys-search">
        <Field label="找模型">
          <input
            type="search"
            value={query}
            onChange={(e) => change(e.target.value)}
            placeholder="輸入模型名稱或實際模型"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <span className="keys-hint" role="status">
          {q ? `找到 ${mainHits + subHits} 個` : `共 ${mainItems.length + subItems.length} 個`}
        </span>
      </div>
      {mainHits > 0 ? main : null}
      {q && mainHits + subHits === 0 ? (
        <DataState kind="empty" title={`找不到「${q}」`} action={<Button onClick={() => change("")}>清除搜尋</Button>}>
          模型名稱和實際模型都沒有這個字。試試只打一部分，例如 gemini。
        </DataState>
      ) : null}
      {subHits > 0 ? (
        <div className="keys-gap">
          <Disclosure
            title={`訂閱的模型名稱（${subHits} 個）`}
            hint="走訂閱帳號，不照 token 計費"
            open={subOpen}
            onOpenChange={setSubOpen}
          >
            {subscription}
          </Disclosure>
        </div>
      ) : null}
    </QueryContext>
  );
}
