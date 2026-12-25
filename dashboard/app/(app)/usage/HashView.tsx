"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { usageViewHref, viewOfAnchor, type RangeParams, type UsageView } from "@/lib/usage-view";

/**
 * 舊網址的錨點（例如 /channels#model-swap）指到的區塊不在目前這一段時，換到對的那一段。
 * # 後面的字不會送到伺服器，只能在瀏覽器做；換過去之後由 HashTarget 捲到位置。
 */
export default function HashView({ view, range }: { view: UsageView; range: RangeParams }) {
  const router = useRouter();
  const { range: preset, from, to } = range;
  useEffect(() => {
    function go() {
      const hash = window.location.hash;
      const want = viewOfAnchor(hash);
      if (want && want !== view) router.replace(usageViewHref(want, { range: preset, from, to }) + hash, { scroll: false });
    }
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [router, view, preset, from, to]);
  return null;
}
