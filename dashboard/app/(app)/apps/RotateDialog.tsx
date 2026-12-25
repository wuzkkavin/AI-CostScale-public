"use client";

import { useState } from "react";
import { Dialog, DialogClose, DialogSubmit } from "@/components/ui";
import { friendlyWarnings } from "@/lib/apps-view";
import { ApiError, callApi, type AppView } from "./shared";
import type { IssuedKey } from "./KeyDialog";

/**
 * 重新簽發金鑰。舊金鑰已經不在閘道上時，伺服器查不到原本限制了哪些模型，
 * 會先退回來；這時在同一個視窗說清楚後果，使用者同意才再送一次。
 */
export function RotateDialog({
  app,
  onIssued,
  onConflict,
  onClose,
}: {
  app: AppView;
  /** defaultModels＝可用模型已經變回預設清單，要提醒重新設定。 */
  onIssued: (issued: IssuedKey, defaultModels: boolean) => void;
  /** 同時有另一次操作改過這個軟體。 */
  onConflict: () => void;
  onClose: () => void;
}) {
  const [missing, setMissing] = useState(false);

  async function submit() {
    const issued = (key: string, warnings: string[]) =>
      onIssued({ appName: app.name, key, mode: "rotated", warnings }, missing);
    try {
      const data = await callApi<{ key: string; warning: string | null }>(
        `/api/apps/${app.id}/rotate-key`,
        "POST",
        missing ? { confirmDefaultModels: true } : undefined
      );
      issued(data.key, friendlyWarnings(data.warning));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      // 新金鑰已經發出、只是沒存進資料庫：金鑰只有這一次看得到，要先交給使用者。
      if (typeof err.data.key === "string") return issued(err.data.key, [err.message]);
      if (err.status === 409 && err.data.code === "old_key_missing" && !missing) {
        setMissing(true);
        return false;
      }
      if (err.status === 409) onConflict();
      throw err;
    }
  }

  return (
    <Dialog
      // 換步驟時重新掛載：焦點回到「取消」，連按兩次 Enter 才不會跳過說明。
      key={missing ? "missing" : "ask"}
      role="alertdialog"
      size="sm"
      title={missing ? `找不到「${app.name}」的舊金鑰，還要重新簽發嗎？` : `重新簽發「${app.name}」的金鑰？`}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <DialogClose autoFocus>取消</DialogClose>
          <DialogSubmit variant="danger">{missing ? "知道了，重新簽發" : "重新簽發"}</DialogSubmit>
        </>
      }
    >
      {missing ? (
        <p>
          舊金鑰已經不在閘道上，原本限制的可用模型也查不到。重新簽發後，可用模型會<strong>變回預設清單</strong>
          ，發完請重新設定。
        </p>
      ) : (
        <ul>
          <li>
            舊金鑰<strong>立刻失效</strong>。換上新金鑰之前，這個軟體的請求全部會被拒絕。
          </li>
          <li>這個軟體裡每一個貼過舊金鑰的欄位，都要換成新的。</li>
          <li>可用模型、訂閱額度、每月硬上限會照舊，過去的花費也會留著。其他軟體不受影響。</li>
        </ul>
      )}
    </Dialog>
  );
}
