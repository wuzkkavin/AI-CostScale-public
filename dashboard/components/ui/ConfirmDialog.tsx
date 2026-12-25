"use client";

import { useState } from "react";
import { nameMatches } from "@/lib/ui-form";
import { Dialog, DialogClose, DialogSubmit } from "./Dialog";
import { Field } from "./Field";

export type ConfirmOptions = {
  /** 問句，寫出對象，例如「刪除「每月上限」這筆預算？」。 */
  title: React.ReactNode;
  /** 按下去會發生什麼事、能不能復原。 */
  body?: React.ReactNode;
  /** 確認鈕寫動作名稱：「刪除」，不寫「確定」。 */
  confirmLabel: string;
  cancelLabel?: string;
  /** 刪掉或收不回來的動作：確認鈕用紅色。 */
  danger?: boolean;
  /** 最危險的動作：要照著輸入這個名稱才能按。 */
  typeToConfirm?: string;
  /** 按下確認後要做的事。執行中關不掉；丟出 Error 會顯示在對話框內並留著。 */
  action?: () => unknown;
};

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = "取消",
  danger = false,
  typeToConfirm,
  action,
  onClose,
}: ConfirmOptions & { onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const ready = !typeToConfirm || nameMatches(typed, typeToConfirm);

  return (
    <Dialog
      role="alertdialog"
      size="sm"
      title={title}
      onClose={onClose}
      onSubmit={async () => {
        if (!ready) return false;
        // 不把 action 的回傳值往外傳：做完就關閉。
        await action?.();
      }}
      footer={
        <>
          <DialogClose autoFocus>{cancelLabel}</DialogClose>
          <DialogSubmit
            variant={danger ? "danger" : "primary"}
            disabledReason={ready ? null : "先在上面的欄位輸入名稱，才能按這顆。"}
          >
            {confirmLabel}
          </DialogSubmit>
        </>
      }
    >
      {typeof body === "string" ? <p>{body}</p> : body}
      {typeToConfirm ? (
        <Field label={<>輸入「{typeToConfirm}」確認</>}>
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </Field>
      ) : null}
    </Dialog>
  );
}
