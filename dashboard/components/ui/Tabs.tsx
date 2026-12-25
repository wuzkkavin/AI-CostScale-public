"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";

export type TabItem = { href: string; label: string };
type TabsProps = {
  /** 給螢幕報讀軟體聽的名稱，例如「用量明細」。 */
  label: string;
  items: TabItem[];
  /** 換頁籤時要一起帶過去的網址參數，例如日期區間。 */
  keep?: string[];
};

/** 頁籤：每一頁籤各有自己的網址，用連結切換。第一項是父層網址時，只有完全相同才算目前頁。 */
export function Tabs(props: TabsProps) {
  // useSearchParams 需要 Suspense；讀不到參數之前先畫不帶參數的連結，版面不會跳動。
  return (
    <Suspense fallback={<TabList {...props} query="" />}>
      <TabsWithQuery {...props} />
    </Suspense>
  );
}

function TabsWithQuery(props: TabsProps) {
  const params = useSearchParams();
  const kept = new URLSearchParams();
  for (const key of props.keep ?? []) {
    const value = params.get(key);
    if (value) kept.set(key, value);
  }
  const query = kept.toString();
  return <TabList {...props} query={query ? `?${query}` : ""} />;
}

function TabList({ label, items, query }: TabsProps & { query: string }) {
  const pathname = usePathname();
  return (
    <nav className="ui-tabs" aria-label={label}>
      {items.map((item) => (
        <Link
          key={item.href}
          href={`${item.href}${query}`}
          aria-current={pathname === item.href ? "page" : undefined}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
