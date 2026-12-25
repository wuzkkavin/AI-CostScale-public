"use client";

/**
 * 收合區：新增表單預設收合、進階設定。
 * 不傳 open 就由瀏覽器自己記住開合；要由程式打開或收起時傳 open 與 onOpenChange。
 */
export function Disclosure({
  title,
  hint,
  defaultOpen = false,
  open,
  onOpenChange,
  id,
  children,
}: {
  title: React.ReactNode;
  /** 標題旁的一句說明：裡面有什麼、什麼時候才需要打開。 */
  hint?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <details
      className="ui-disclosure"
      id={id}
      open={open ?? defaultOpen}
      onToggle={(e) => {
        if (e.currentTarget.open !== open) onOpenChange?.(e.currentTarget.open);
      }}
    >
      <summary>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 6l6 6-6 6" />
        </svg>
        <span className="ui-disclosure-title">{title}</span>
        {hint ? <span className="ui-disclosure-hint">{hint}</span> : null}
      </summary>
      <div className="ui-disclosure-body">{children}</div>
    </details>
  );
}
