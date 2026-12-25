"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { Button, ButtonLink } from "@/components/ui";

/** 頁面出錯時的畫面。原始錯誤只寫進主控台，不給使用者看。 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const pathname = usePathname();
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest =
    typeof error === "object" && error !== null && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;

  return (
    <section className="block">
      <div className="panel">
        <div className="ui-state ui-state-error" role="alert">
          <h1 className="ui-state-title">這一頁暫時打不開</h1>
          <div className="ui-state-body">
            <p>你的資料沒有不見，是這一頁顯示時出了問題。請先按「再試一次」。</p>
            <p>還是打不開的話，先去別的頁面，過幾分鐘再回來。</p>
          </div>
          <div className="ui-state-actions">
            <Button variant="primary" onClick={() => retry()}>
              再試一次
            </Button>
            {pathname === "/" ? null : <ButtonLink href="/">回總覽</ButtonLink>}
          </div>
          {digest ? (
            <p className="ui-state-code">
              找人協助時，請附上這組代號：<code>{digest}</code>
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
