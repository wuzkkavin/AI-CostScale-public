"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Button, ButtonLink, Disclosure, Field } from "@/components/ui";
import { filterSummary, requestsHref, type RangeParams, type RequestQuery } from "@/lib/usage-view";

/**
 * 篩選與排序。值一律以網址為準：外層用整串網址當 key，網址一變就重新建立，
 * 上一頁、下一頁、翻頁之後選單才會和清單一致。
 *
 * 手機預設收成一行，用瀏覽器內建的收合，程式還沒載入也打得開；桌面由 requests.css 固定展開。
 */
export default function RequestFilter({
  range,
  query,
  apps,
  tags,
  filtered,
}: {
  range: RangeParams;
  query: RequestQuery;
  apps: { value: string; label: string }[];
  tags: string[];
  filtered: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);

  const collapse = () => form.current?.closest("details")?.removeAttribute("open");

  // 瀏覽器從快取還原整頁時，選單會停在離開前的樣子，要改回網址的值。
  // 一般載入不重設：程式載入完成前就選好的條件要留著（重新整理的還原由 autoComplete="off" 擋掉）。
  useEffect(() => {
    const restore = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      form.current?.reset();
      collapse();
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  const current = filterSummary(query, apps.find((a) => a.value === query.app)?.label);
  return (
    <div className="req-filter-box">
      <Disclosure title="篩選與排序" hint={current || undefined}>
        <form
          ref={form}
          method="get"
          action="/usage/requests#request-log"
          autoComplete="off"
          className="req-filter"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const get = (name: string) => String(data.get(name) ?? "");
            router.push(requestsHref(range, { app: get("app"), tag: get("tag"), status: get("status"), sort: get("sort") }));
            collapse();
          }}
        >
          {(["range", "from", "to"] as const).map((k) =>
            range[k] ? <input key={k} type="hidden" name={k} value={range[k]} /> : null
          )}
          <Field label="軟體">
            <select name="app" defaultValue={query.app}>
              <option value="all">全部</option>
              <option value="none">未歸戶（認不出哪個軟體）</option>
              {apps.map((a) => (
                <option key={a.value} value={a.value}>{a.label}</option>
              ))}
            </select>
          </Field>
          <Field label="標籤">
            <select name="tag" defaultValue={query.tag}>
              <option value="">全部</option>
              {tags.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </Field>
          <Field label="結果">
            <select name="status" defaultValue={query.status}>
              <option value="all">全部</option>
              <option value="success">成功</option>
              <option value="failure">失敗</option>
            </select>
          </Field>
          <Field label="排序">
            <select name="sort" defaultValue={query.sort}>
              <option value="time">時間，新的在前</option>
              <option value="spend">花費，高的在前</option>
            </select>
          </Field>
          <div className="req-filter-actions">
            <Button type="submit" variant="primary">套用篩選</Button>
            {filtered ? <ButtonLink href={requestsHref(range, { sort: query.sort })}>清除篩選</ButtonLink> : null}
          </div>
        </form>
      </Disclosure>
    </div>
  );
}
