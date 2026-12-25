"use client";

import { useState } from "react";
import { Dialog, DialogClose, DialogSubmit, Field, Notice, useConfirm, useFormDialog, useToast } from "@/components/ui";
import { changedMeta, friendlyError } from "@/lib/apps-view";
import { hasChanges } from "@/lib/board-edit";
import { subLabel } from "@/lib/key-models";
import { callApi, type AppView } from "./shared";

const SUBS = [
  { key: "sub-claude", hint: "用你的 Claude Code 訂閱。" },
  { key: "sub-codex", hint: "用你的 ChatGPT（Codex）訂閱。" },
  { key: "sub-gemini", hint: "用你的 Google（Antigravity）訂閱。" },
  // 產圖走 Codex 內建的產圖功能，吃同一個週額度池；分成兩個名稱是因為端點不同。
  { key: "sub-imagegen", hint: "跟 Codex 共用同一份每週額度，多勾這個不會多一份。" },
  {
    key: "sub-agy-claude",
    hint: "跟上面的 Claude 是兩份不同的額度。這份很少，只適合量少、可以等的用途。",
  },
] as const;

type SaveResult = { warning?: string };

/** 這個軟體可以用你的哪些訂閱額度。 */
export function SubsDialog({
  app,
  onSaved,
  onClose,
}: {
  app: AppView;
  onSaved: () => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const before = app.sub?.subs ?? [];
  const [picked, setPicked] = useState<string[]>(before);
  const added = picked.filter((s) => !before.includes(s));

  async function save() {
    // 開放訂閱會讓這個軟體用掉你自己的額度，要再確認一次；只是關掉就不用問。
    if (added.length > 0) {
      const ok = await confirm({
        title: `讓「${app.name}」用你的訂閱額度？`,
        body: (
          <>
            <p>
              要開放的是：<strong>{added.map(subLabel).join("、")}</strong>。
            </p>
            <p>訂閱的額度與速度限制是整個帳號共用的。這個軟體用太多時，你自己正在用的 Claude、Codex 也會一起被擋。</p>
          </>
        ),
        confirmLabel: "開放",
      });
      if (!ok) return false;
    }
    const data = await callApi<SaveResult>("/api/app-subscriptions", "POST", { appId: app.id, subs: picked });
    if (data.warning) toast.warn(friendlyError(data.warning));
    else toast.success(`「${app.name}」的訂閱額度設定已儲存，也已經套用到閘道。`);
    onSaved();
  }

  return (
    <Dialog
      title={`「${app.name}」可以用哪些訂閱額度`}
      onClose={onClose}
      onSubmit={save}
      dirty={hasChanges([...before].sort(), [...picked].sort())}
      footer={
        <>
          <DialogClose />
          <DialogSubmit>儲存訂閱額度</DialogSubmit>
        </>
      }
    >
      <p>勾選之後，這個軟體就能用你的訂閱，不另外計費。多數軟體不需要開。</p>
      <Notice tone="warn" title="有別人在用的軟體不要開">
        別人的請求也會用掉你的額度。拿個人訂閱去服務別人，也會有違反各家使用條款的問題。
      </Notice>
      <div className="apps-subs">
        {SUBS.map((s) => (
          <Field
            key={s.key}
            label={subLabel(s.key)}
            hint={
              <>
                {s.hint} 模型名稱填 <code className="apps-mono">{s.key}</code>。
              </>
            }
          >
            <input
              type="checkbox"
              checked={picked.includes(s.key)}
              onChange={(e) =>
                setPicked((prev) => (e.target.checked ? [...prev, s.key] : prev.filter((x) => x !== s.key)))
              }
            />
          </Field>
        ))}
      </div>
      <p className="apps-hint">
        這裡只決定「能不能用」。什麼時候用、用哪一個，由軟體填的模型名稱決定，同一個軟體可以不同功能用不同的。
      </p>
    </Dialog>
  );
}

/** 備註、複查日、看板名、帳單標籤：一次改完，只存資料庫，不影響金鑰。 */
export function useEditMeta(onSaved: () => void) {
  const ask = useFormDialog();
  const toast = useToast();
  return async (app: AppView) => {
    const sub = app.sub;
    if (!sub) return;
    let changed = true;
    const saved = await ask({
      title: `編輯「${app.name}」的資料`,
      body: "都是選填，清空就是取消。改這裡不會影響金鑰。",
      submitLabel: "儲存資料",
      fields: [
        {
          name: "note",
          label: "備註",
          type: "textarea",
          hint: "寫給自己看的提醒，例如「開賣前要關掉訂閱額度」。",
          defaultValue: sub.note,
        },
        {
          name: "reviewAt",
          label: "複查日",
          type: "date",
          hint: "到期前一週會提醒你回來看，這個軟體還要不要用訂閱額度。",
          defaultValue: sub.reviewAt,
        },
        {
          name: "boardProjectName",
          label: "看板名",
          type: "text",
          hint: "「專案看板」上那張卡片的名字，要一字不差。沒填，卡片上就不會顯示花費。",
          placeholder: "例如 my-shop-website",
          defaultValue: sub.boardName,
        },
        {
          name: "billingClientIds",
          label: "帳單標籤",
          type: "text",
          hint: "軟體送給 Google 的 client_id，用來對上 GCP 帳單。多個用逗號分開；改過名的話，舊的也要一起列。兩個標籤在同一段時間都有花費，代表是兩個軟體，不要填在一起。",
          placeholder: "例如 my_shop",
          defaultValue: sub.billingIds.join(", "),
        },
      ],
      onSubmit: async (v) => {
        const patch = changedMeta(sub, v);
        changed = Object.keys(patch).length > 0;
        if (!changed) return;
        const data = await callApi<{ apps?: { id: number }[] }>("/api/app-subscriptions", "POST", { appId: app.id, ...patch });
        // 資料庫寫不進去時伺服器一樣回成功，只是清單是空的。
        if (!data.apps?.some((a) => a.id === app.id)) throw new Error("沒有存進去，資料庫暫時連不上。請稍後再按一次。");
      },
    });
    if (!saved) return;
    if (!changed) {
      toast.info("資料沒有改動。");
      return;
    }
    toast.success(`「${app.name}」的資料已儲存。`);
    onSaved();
  };
}
