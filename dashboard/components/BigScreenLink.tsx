"use client";

import { useRouter } from "next/navigation";

/**
 * 頁首的「切換到大屏」。
 *
 * 只負責進大屏，外觀沿用這台電腦上次選的那一種；換外觀用大屏裡的「風格」按鈕。
 * 進場就自動換的話，使用者沒有辦法固定住喜歡的那一種。
 */
export default function BigScreenLink() {
  const router = useRouter();

  return (
    <button
      type="button"
      className="btn-ghost bigscreen-link"
      onClick={() => router.push("/bigscreen")}
      title="切換到全畫面的營運大屏"
    >
      切換到大屏
    </button>
  );
}
