export type NoticeTone = "info" | "success" | "warn" | "error";

const TONE_TEXT: Record<NoticeTone, string> = { info: "說明", success: "完成", warn: "注意", error: "錯誤" };
const TONE_PATH: Record<NoticeTone, string> = {
  info: "M12 11v5M12 7.5v.5",
  success: "M8 12.5l2.7 2.7L16 9.5",
  warn: "M12 7v6M12 16v.5",
  error: "M9 9l6 6M15 9l-6 6",
};

/** 訊息框：資訊、成功、警告、錯誤。固定留在版面裡；一閃而過的結果用 Toast。 */
export function Notice({
  tone = "info",
  title,
  children,
  action,
  className,
}: {
  tone?: NoticeTone;
  title?: React.ReactNode;
  children?: React.ReactNode;
  /** 放在右側的按鈕，例如「知道了」。 */
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`ui-notice ui-notice-${tone}${className ? ` ${className}` : ""}`}
      role={tone === "error" ? "alert" : tone === "success" ? "status" : undefined}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d={TONE_PATH[tone]} />
      </svg>
      <div className="ui-notice-body">
        <span className="ui-sr">{TONE_TEXT[tone]}：</span>
        {title ? <strong className="ui-notice-title">{title}</strong> : null}
        {children}
      </div>
      {action ? <div className="ui-notice-action">{action}</div> : null}
    </div>
  );
}
