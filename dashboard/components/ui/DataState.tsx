"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, ButtonLink } from "./Button";

type Common = {
  title?: React.ReactNode;
  /** 站內連結，寫出去哪一頁做什麼，例如「到「金鑰與模型」新增供應商金鑰」。 */
  link?: { href: string; label: string };
  /** 自訂按鈕（例如打開同一頁的新增表單），排在連結前面。 */
  action?: React.ReactNode;
};

export type DataStateProps =
  /** 沒資料、尚未設定：title 說現況，children 說「為什麼是空的、去哪一頁、按哪一顆」。 */
  | (Common & { kind: "empty" | "setup"; title: React.ReactNode; children: React.ReactNode })
  /** 讀取失敗：what 寫讀不到的是什麼，例如「預算」。 */
  | (Common & { kind: "error"; what?: string; children?: React.ReactNode; onRetry?: () => unknown })
  | { kind: "loading"; what?: string; rows?: number };

/** 中文和英文、數字之間補半形空格，呼叫端就不用自己在 what 前面加。 */
function spaced(text: string): string {
  return text.replace(/(\p{Script=Han})([A-Za-z0-9])/gu, "$1 $2").replace(/([A-Za-z0-9])(\p{Script=Han})/gu, "$1 $2");
}

export function DataState(props: DataStateProps) {
  if (props.kind === "loading") return <LoadingState what={props.what} rows={props.rows} />;
  const isError = props.kind === "error";
  const title = props.title ?? (isError ? spaced(`暫時讀不到${props.what ?? "資料"}`) : null);
  return (
    <div className={`ui-state ui-state-${props.kind}`} role={isError ? "alert" : undefined}>
      <p className="ui-state-title">{title}</p>
      <div className="ui-state-body">
        {isError ? <p>資料沒有不見，是暫時讀不到。請按「重新載入」再試一次。</p> : null}
        {typeof props.children === "string" ? <p>{props.children}</p> : props.children}
      </div>
      {isError || props.action || props.link ? (
        <div className="ui-state-actions">
          {props.kind === "error" ? <RetryButton onRetry={props.onRetry} /> : null}
          {props.action}
          {props.link ? <ButtonLink href={props.link.href}>{props.link.label}</ButtonLink> : null}
        </div>
      ) : null}
    </div>
  );
}

function RetryButton({ onRetry }: { onRetry?: () => unknown }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="primary"
      loading={pending}
      loadingLabel="讀取中…"
      onClick={onRetry ?? (() => start(() => router.refresh()))}
    >
      重新載入
    </Button>
  );
}

function LoadingState({ what = "資料", rows = 3 }: { what?: string; rows?: number }) {
  return (
    <div className="ui-state ui-skeleton" role="status">
      <span className="ui-sr">{spaced(`正在讀取${what}`)}…</span>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="ui-bone" aria-hidden="true" />
      ))}
    </div>
  );
}
