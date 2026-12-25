"use client";

import { usePathname } from "next/navigation";
import { PageHead } from "@/components/ui";

/** 三個頁籤共用同一個標題，說明句與「本頁說明」跟著目前的頁籤換。 */
const TABS: Record<string, { desc: string; help: string }> = {
  "/usage": { desc: "看每一種來源用了多少，以及現在能不能用。", help: "usage" },
  "/usage/requests": { desc: "一筆一筆查：哪個軟體、什麼時候、用哪個模型、花多少錢。", help: "requests" },
  "/usage/billing": { desc: "Google 實際出帳的金額，用來核對閘道算的數字。", help: "billing" },
};

export default function UsageHead() {
  const pathname = usePathname();
  const tab = TABS[pathname] ?? TABS["/usage"];
  return <PageHead title="用量明細" desc={tab.desc} help={tab.help} />;
}
