"use client";

import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { errorText } from "@/lib/ui-form";
import { Button, type ButtonProps } from "./Button";
import { Notice } from "./Notice";

/* ── 目前開著的對話框（可疊放，最後一個在最上層） ── */
const stack: HTMLDialogElement[] = [];
const openers = new WeakMap<HTMLDialogElement, HTMLElement>();
const openedAt = new WeakMap<HTMLDialogElement, number>();
const listeners = new Set<() => void>();
const top = () => stack[stack.length - 1] ?? null;
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const never = () => () => {};

/** 最上層的對話框；Toast 要掛在它裡面才不會被蓋住。 */
export function useTopDialog(): HTMLDialogElement | null {
  return useSyncExternalStore(subscribe, top, () => null);
}

/** 這個對話框是什麼時候打開的（毫秒）。 */
export const dialogOpenedAt = (el: HTMLDialogElement) => openedAt.get(el) ?? 0;

function stackChanged() {
  const root = document.documentElement;
  if (stack.length === 0) {
    delete root.dataset.uiLocked;
  } else if (root.dataset.uiLocked === undefined) {
    // 原本有捲軸才保留它的寬度，鎖定時版面不會左右跳。
    root.dataset.uiLocked = window.innerWidth > root.clientWidth ? "gutter" : "";
  }
  listeners.forEach((fn) => fn());
}

function tabbables(el: HTMLElement): HTMLElement[] {
  const sel = "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]";
  return [...el.querySelectorAll<HTMLElement>(sel)].filter((n) => n.tabIndex >= 0 && n.checkVisibility());
}

function openDialog(el: HTMLDialogElement) {
  const opener = document.activeElement;
  if (opener instanceof HTMLElement && opener !== document.body) openers.set(el, opener);
  el.showModal();
  openedAt.set(el, Date.now());
  stack.push(el);
  // 預設焦點：有指定的優先，其次第一個輸入框，都沒有就放在內容區（方向鍵可捲動）。
  const target =
    el.querySelector<HTMLElement>("[data-autofocus]") ??
    el.querySelector<HTMLElement>(".ui-dialog-body :is(input,select,textarea):not([disabled])") ??
    el.querySelector<HTMLElement>(".ui-dialog-body");
  target?.focus();
  stackChanged();
}

function closeDialog(el: HTMLDialogElement) {
  const opener = openers.get(el);
  stack.splice(stack.indexOf(el), 1);
  // 從這個對話框裡開出去的另一個還開著：把「關閉後回到哪裡」交給它。
  if (opener) for (const d of stack) if (el.contains(openers.get(d) ?? null)) openers.set(d, opener);
  el.close();
  if (opener?.isConnected) opener.focus();
  stackChanged();
}

type DialogState = { requestClose: () => void; busy: boolean };
const DialogContext = createContext<DialogState>({ requestClose: () => {}, busy: false });

export type DialogProps = {
  /** 可省略：`{target ? <Dialog …/> : null}` 這種寫法不必傳。 */
  open?: boolean;
  title: React.ReactNode;
  /** 真的要關閉時才會呼叫；有未儲存的內容時已經先問過了。 */
  onClose: () => void;
  children?: React.ReactNode;
  /** 固定在底部的按鈕列，放 <DialogClose /> 與 <DialogSubmit>。 */
  footer?: React.ReactNode;
  /**
   * 給了就變成表單，由 <DialogSubmit> 或 Enter 觸發。完成後自動關閉；
   * 丟出 Error 會把訊息顯示在對話框內並留著；回傳 false 則留著不關。
   */
  onSubmit?: () => unknown;
  /** 有還沒儲存的內容：Esc、點背景、關閉鈕、取消鈕都會先問。 */
  dirty?: boolean;
  /** 送出中：關不掉。用 onSubmit 時會自動處理。 */
  busy?: boolean;
  /** 由外面給的錯誤訊息，顯示在按鈕上方。 */
  error?: React.ReactNode;
  /** full 幾乎佔滿畫面，給看大圖用。 */
  size?: "sm" | "md" | "lg" | "full";
  role?: "dialog" | "alertdialog";
};

export function Dialog({ open = true, ...rest }: DialogProps) {
  const mounted = useSyncExternalStore(never, () => true, () => false);
  if (!open || !mounted) return null;
  // 掛在 body：不受表格、父層表單與排版影響。
  return createPortal(<DialogPanel {...rest} />, document.body);
}

function DialogPanel({
  title,
  onClose,
  children,
  footer,
  onSubmit,
  dirty = false,
  busy: busyProp = false,
  error,
  size = "md",
  role = "dialog",
}: Omit<DialogProps, "open">) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const lock = useRef(false);
  const downOutside = useRef(false);
  const busy = busyProp || submitting;

  function requestClose() {
    if (busy || lock.current) return;
    if (dirty) setAsking(true);
    else onClose();
  }

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    openDialog(el);
    return () => closeDialog(el);
  }, []);

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const el = ref.current;
    if (!el || top() !== el) return;
    if (e.key === "Escape") {
      // 中文輸入法選字時按 Esc 是取消選字，不是要關閉。
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      requestClose();
    } else if (e.key === "Tab") {
      // 往前或往後已經沒有可以停的地方，就繞回另一端，焦點不會跑出對話框。
      const list = tabbables(el);
      const at = document.activeElement;
      const side = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      const hasNext = at && el.contains(at) && list.some((n) => at.compareDocumentPosition(n) & side);
      if (hasNext) return;
      e.preventDefault();
      list[e.shiftKey ? list.length - 1 : 0]?.focus();
    }
  });
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey(e);
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, []);

  /** 點在卡片外面（背景）。 */
  function outside(e: React.MouseEvent) {
    if (e.target !== e.currentTarget) return false;
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!onSubmit || busyProp || lock.current) return;
    lock.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      if ((await onSubmit()) !== false) onClose();
    } catch (err) {
      console.error(err);
      setSubmitError(errorText(err));
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }

  const shownError = error ?? submitError;
  const content = (
    <>
      <div className="ui-dialog-head">
        <h2 className="ui-dialog-title" id={titleId}>
          {title}
        </h2>
        <Button variant="text" size="sm" onClick={requestClose} disabled={busy}>
          關閉
        </Button>
      </div>
      <div className="ui-dialog-body" tabIndex={-1}>
        {children}
      </div>
      {shownError ? (
        <div className="ui-dialog-error">
          <Notice tone="error">{shownError}</Notice>
        </div>
      ) : null}
      {footer ? <div className="ui-dialog-foot">{footer}</div> : null}
    </>
  );

  return (
    <DialogContext value={{ requestClose, busy }}>
      <dialog
        ref={ref}
        className={`ui-dialog ui-dialog-${size}`}
        role={role}
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        onCancel={(e) => {
          // 手機的返回手勢走這裡；檔案選擇框的取消事件會冒泡上來，要排除。
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          requestClose();
        }}
        onClose={(e) => {
          // 瀏覽器強制關掉、但我們還沒同意：重新打開再走正常流程。
          const el = e.currentTarget;
          if (e.target !== el || el.open || !stack.includes(el)) return;
          el.showModal();
          requestClose();
        }}
        onMouseDown={(e) => {
          downOutside.current = outside(e);
        }}
        onClick={(e) => {
          e.stopPropagation();
          // 按下與放開都在背景才算，從輸入框拖曳選字到外面不算。
          if (downOutside.current && outside(e)) requestClose();
        }}
      >
        {onSubmit ? (
          <form className="ui-dialog-panel" noValidate onSubmit={submit}>
            {content}
          </form>
        ) : (
          <div className="ui-dialog-panel">{content}</div>
        )}
      </dialog>
      {asking ? (
        <Dialog
          role="alertdialog"
          size="sm"
          title="內容還沒儲存，要關閉嗎？"
          onClose={() => setAsking(false)}
          footer={
            <>
              <DialogClose autoFocus>繼續編輯</DialogClose>
              <Button variant="danger" onClick={onClose}>
                放棄修改並關閉
              </Button>
            </>
          }
        >
          <p>關閉之後，剛才填的內容會消失。</p>
        </Dialog>
      ) : null}
    </DialogContext>
  );
}

/** 對話框裡的取消鈕：有未儲存的內容會先問，送出中不能按。 */
export function DialogClose({
  children = "取消",
  autoFocus = false,
}: {
  children?: React.ReactNode;
  /** 開啟時焦點放在這顆。 */
  autoFocus?: boolean;
}) {
  const { requestClose, busy } = useContext(DialogContext);
  return (
    <Button onClick={requestClose} disabled={busy} data-autofocus={autoFocus || undefined}>
      {children}
    </Button>
  );
}

/** 對話框裡的送出鈕，搭配 Dialog 的 onSubmit；送出中自動顯示載入中。 */
export function DialogSubmit({ variant = "primary", loading, ...rest }: Omit<ButtonProps, "type" | "onClick">) {
  const { busy } = useContext(DialogContext);
  return <Button {...rest} variant={variant} type="submit" loading={loading || busy} />;
}
