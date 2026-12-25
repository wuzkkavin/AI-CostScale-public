"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";

export type ButtonVariant = "primary" | "default" | "text" | "danger";
type Look = {
  /** primary 主要（一個畫面一顆）、default 一般、text 文字、danger 危險。 */
  variant?: ButtonVariant;
  /** sm 給表格列內用；危險的小按鈕只有紅框，不是實心。 */
  size?: "md" | "sm";
};

function look({ variant = "default", size = "md" }: Look, extra?: string) {
  return ["ui-btn", `ui-btn-${variant}`, size === "sm" ? "ui-btn-sm" : "", extra ?? ""].filter(Boolean).join(" ");
}

export type ButtonProps = Look &
  Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
    /** 回傳 Promise 時，完成前自動顯示載入中，並擋掉重複的點擊。 */
    onClick?: (e: React.MouseEvent<HTMLButtonElement>) => unknown;
    /** 由外面控制的載入中。 */
    loading?: boolean;
    loadingLabel?: string;
    /** 現在不能按的原因。按鈕會變淡，但按下去會顯示這句話，不會毫無反應。 */
    disabledReason?: string | null;
    ref?: React.Ref<HTMLButtonElement>;
  };

export function Button({
  variant,
  size,
  loading = false,
  loadingLabel = "處理中…",
  disabledReason,
  onClick,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [asked, setAsked] = useState(false);
  const reasonId = useId();
  const busy = loading || pending;
  const blocked = Boolean(disabledReason);

  async function press(e: React.MouseEvent<HTMLButtonElement>) {
    // 用 aria-disabled 而不是 disabled：焦點不會掉，按下去也有回應。
    if (busy || running.current || blocked) {
      e.preventDefault();
      if (blocked && !busy) setAsked(true);
      return;
    }
    const result = onClick?.(e);
    if (!(result instanceof Promise)) return;
    running.current = true;
    setPending(true);
    try {
      await result;
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  const showReason = blocked && asked && !busy;
  const button = (
    <button
      {...rest}
      type={type}
      className={look({ variant, size }, className)}
      aria-disabled={busy || blocked || undefined}
      aria-busy={busy || undefined}
      aria-describedby={showReason ? reasonId : rest["aria-describedby"]}
      onClick={press}
    >
      {busy ? loadingLabel : children}
    </button>
  );
  if (!blocked) return button;
  return (
    <span className="ui-btn-wrap">
      {button}
      <span className="ui-btn-reason" id={reasonId} role="status">
        {showReason ? disabledReason : null}
      </span>
    </span>
  );
}

/** 長得像按鈕的站內連結。 */
export function ButtonLink({
  variant,
  size,
  className,
  ...rest
}: Look & React.ComponentProps<typeof Link>) {
  return <Link {...rest} className={look({ variant, size }, className)} />;
}
