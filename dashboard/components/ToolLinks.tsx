"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  {
    href: "/settings",
    label: "設定",
    icon: "M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4M16 4v4M8 10v4M14 16v4",
  },
  {
    href: "/manual",
    label: "說明",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.8M12 17v.2",
  },
];

/** 右上角的「設定」「說明」。手機上只剩圖示，名稱靠 aria-label。 */
export default function ToolLinks() {
  const pathname = usePathname();
  return LINKS.map(({ href, label, icon }) => (
    <Link
      key={href}
      href={href}
      className="btn-ghost tool-link"
      aria-label={label}
      title={label}
      aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
    >
      <svg className="tool-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={icon} />
      </svg>
      <span className="tool-label">{label}</span>
    </Link>
  ));
}
