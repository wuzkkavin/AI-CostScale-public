"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import type { FormField, ValuesOf } from "@/lib/ui-form";
import { ConfirmDialog, type ConfirmOptions } from "./ConfirmDialog";
import { FormDialog, type FormDialogOptions } from "./FormDialog";
import { ToastRegion, type ToastItem } from "./Toast";
import type { NoticeTone } from "./Notice";

type AskConfirm = (options: ConfirmOptions) => Promise<boolean>;
type AskForm = <const Fs extends readonly FormField[]>(options: FormDialogOptions<Fs>) => Promise<ValuesOf<Fs> | null>;
type Toast = Record<NoticeTone, (text: React.ReactNode) => void>;

type Request = { id: number; cancel: () => void; render: (remove: () => void) => React.ReactNode };

const UiContext = createContext<{ confirm: AskConfirm; form: AskForm; toast: Toast } | null>(null);

function useUi() {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("外層沒有 <UiProvider>，useConfirm、useFormDialog、useToast 不能用（見 components/ui/README.md）");
  return ui;
}

/** 取代 confirm()：`if (!(await confirm({ … }))) return;` */
export const useConfirm = () => useUi().confirm;
/** 取代 prompt()：一次問完所有欄位，取消時得到 null。 */
export const useFormDialog = () => useUi().form;
/** 操作結果提示：toast.success("已儲存")。 */
export const useToast = () => useUi().toast;

/** 提供確認框、表單對話框與提示。整個 (app) 掛一個，放在 AppShell 的最外層。 */
export function UiProvider({ children }: { children: React.ReactNode }) {
  const nextId = useRef(0);
  const [requests, setRequests] = useState<Request[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pathname = usePathname();

  const removeToast = useCallback((id: number) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const api = useMemo(() => {
    const add = (r: Omit<Request, "id">) => {
      const id = ++nextId.current;
      setRequests((prev) => [...prev, { ...r, id }]);
    };
    const confirm: AskConfirm = (o) =>
      new Promise((resolve) =>
        add({
          cancel: () => resolve(false),
          render: (remove) => (
            <ConfirmDialog
              {...o}
              action={async () => {
                await o.action?.();
                resolve(true);
              }}
              onClose={remove}
            />
          ),
        })
      );
    const form: AskForm = (o) =>
      new Promise((resolve) =>
        add({
          cancel: () => resolve(null),
          render: (remove) => (
            <FormDialog
              {...o}
              onSubmit={async (values) => {
                await o.onSubmit?.(values as Parameters<NonNullable<typeof o.onSubmit>>[0]);
                resolve(values as never);
              }}
              onClose={remove}
            />
          ),
        })
      );
    const push = (tone: NoticeTone) => (text: React.ReactNode) => {
      const id = ++nextId.current;
      // 同一句話不重複疊放。
      setToasts((prev) => [...prev.filter((t) => t.tone !== tone || t.text !== text), { id, at: Date.now(), tone, text }]);
    };
    const toast: Toast = { info: push("info"), success: push("success"), warn: push("warn"), error: push("error") };
    return { confirm, form, toast };
  }, []);

  // 換頁時（例如按瀏覽器的上一頁）還開著的詢問一律當作取消。
  useEffect(
    () => () =>
      setRequests((prev) => {
        prev.forEach((r) => r.cancel());
        return [];
      }),
    [pathname]
  );

  return (
    <UiContext value={api}>
      {children}
      {requests.map((r) => (
        <RequestSlot key={r.id} request={r} onRemove={() => {
          r.cancel();
          setRequests((prev) => prev.filter((x) => x.id !== r.id));
        }} />
      ))}
      <ToastRegion items={toasts} onRemove={removeToast} />
    </UiContext>
  );
}

function RequestSlot({ request, onRemove }: { request: Request; onRemove: () => void }) {
  return request.render(onRemove);
}
