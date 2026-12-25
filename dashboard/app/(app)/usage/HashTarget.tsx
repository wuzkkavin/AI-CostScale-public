"use client";

import { useEffect } from "react";

/** 從別頁或同頁的錨點過來時：目標（或外層）是收合區就先展開，再捲到位置。 */
export default function HashTarget() {
  useEffect(() => {
    function go() {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const el = id ? document.getElementById(id) : null;
      if (!el) return;
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        if (n instanceof HTMLDetailsElement) n.open = true;
      }
      el.scrollIntoView();
    }
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);
  return null;
}
