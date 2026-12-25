"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV_ITEMS = [
  { href: "/", label: "總覽" },
  { href: "/apps", label: "軟體" },
  { href: "/keys", label: "金鑰與模型" },
  { href: "/subscriptions", label: "訂閱" },
  { href: "/budgets", label: "預算告警" },
  { href: "/usage", label: "用量明細" },
  { href: "/projects", label: "專案看板" },
] as const;

export default function NavRail() {
  const pathname = usePathname();
  const railRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    let cancelled = false;

    // 依捲動位置決定哪一邊要漸淡（差 1px 以內視為到底，避免次像素誤差）
    function update() {
      if (!rail) return;
      const left = rail.scrollLeft > 1;
      const right = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 1;
      setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    }

    // 只改導覽列自己的 scrollLeft。不用 scrollIntoView：它會連整頁一起垂直捲動。
    function showCurrent() {
      if (!rail || cancelled) return;
      const current = rail.querySelector<HTMLElement>('[aria-current="page"]');
      if (current) {
        const railBox = rail.getBoundingClientRect();
        const box = current.getBoundingClientRect();
        rail.scrollLeft += box.left + box.width / 2 - (railBox.left + railBox.width / 2);
      }
      update();
    }

    showCurrent();
    // 字型載入後項目寬度會變，重新對位一次
    document.fonts.ready.then(showCurrent);
    rail.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    return () => {
      cancelled = true;
      rail.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [pathname]);

  // 鍵盤移到漸淡區裡的項目時，多捲一段讓整個焦點框露出來。
  // 只處理鍵盤焦點：滑鼠按下時移動項目會讓點擊落空。
  function keepClear(e: React.FocusEvent<HTMLDivElement>) {
    const rail = railRef.current;
    const item = e.target as HTMLElement;
    if (!rail || !item.matches(":focus-visible")) return;
    const inset = 44; // 要大於 globals.css 的漸淡寬度 2.5rem
    const railBox = rail.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    if (box.right > railBox.right - inset) rail.scrollLeft += box.right - (railBox.right - inset);
    else if (box.left < railBox.left + inset) rail.scrollLeft -= railBox.left + inset - box.left;
  }

  return (
    <div
      onFocus={keepClear}
      className="nav-rail"
      ref={railRef}
      data-more-left={more.left ? "" : undefined}
      data-more-right={more.right ? "" : undefined}
    >
      {NAV_ITEMS.map((item) => {
        const current = pathname === item.href || (item.href !== "/" && pathname.startsWith(`${item.href}/`));
        return (
          <Link key={item.href} href={item.href} aria-current={current ? "page" : undefined}>
            {item.label}
          </Link>
        );
      })}
    </div>
  );
}
