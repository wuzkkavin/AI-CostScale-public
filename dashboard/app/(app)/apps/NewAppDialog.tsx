"use client";

import { useState } from "react";
import Link from "next/link";
import { Dialog, DialogClose, DialogSubmit, Disclosure, Field } from "@/components/ui";
import { friendlyError, normalizeTags } from "@/lib/apps-view";
import { ApiError, callApi } from "./shared";
import type { IssuedKey } from "./KeyDialog";

const EMPTY = { name: "", description: "", board: "", tags: "" };

/** 新增軟體：只有名稱必填。成功後把金鑰交給 onCreated 顯示。 */
export function NewAppDialog({
  takenNames,
  onCreated,
  onClose,
}: {
  /** 已經用掉的名稱，含已封存的：資料庫不收重複，金鑰卻會先發出去。 */
  takenNames: string[];
  onCreated: (key: IssuedKey) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState(EMPTY);
  const [nameError, setNameError] = useState<string | null>(null);
  const set = (key: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
    if (key === "name") setNameError(null);
  };

  function rejectName(message: string) {
    setNameError(message);
    document.getElementById("new-app-name")?.focus();
    return false;
  }

  async function submit() {
    const name = form.name.trim();
    if (!name) return rejectName("請填軟體名稱。");
    if (takenNames.includes(name)) return rejectName("這個名稱已經用過了（已封存的也算），請換一個。");

    const warnings: string[] = [];
    let data: { app?: { id: number }; key: string; aclWarning?: string | null };
    try {
      data = await callApi("/api/apps", "POST", { name, description: form.description.trim() || undefined });
    } catch (err) {
      // 金鑰已經發出、只是沒存進清單：金鑰只有這一次看得到，一定要先交給使用者。
      if (!(err instanceof ApiError) || typeof err.data.key !== "string") throw err;
      onCreated({
        appName: name,
        key: err.data.key,
        mode: "new",
        warnings: [
          <>
            金鑰已經產生，但軟體沒有存進清單，花費會算進「未歸戶」。建議先不要用這一把：關掉這個視窗，等一分鐘，用同一個名稱再新增一次。還是不行的話，照說明頁的
            <Link href="/manual#troubleshooting" target="_blank">
              「打不通的時候」
            </Link>
            （會開新分頁）檢查。
          </>,
        ],
      });
      return;
    }

    if (data.aclWarning) {
      warnings.push(
        `可用模型的限制沒有套上，這把金鑰現在什麼模型都能用，包含你的訂閱額度。關掉這個視窗後，請按這個軟體的「詳細」，再按「重新同步」。原因：${friendlyError(data.aclWarning)}`
      );
    }
    const tags = normalizeTags(form.tags);
    const board = form.board.trim();
    if (data.app && (tags || board)) {
      try {
        await callApi("/api/app-subscriptions", "POST", {
          appId: data.app.id,
          ...(board ? { boardProjectName: board } : {}),
          ...(tags ? { billingClientIds: tags } : {}),
        });
      } catch {
        warnings.push("進階設定裡的看板名與帳單標籤沒有存到。請到這個軟體的「詳細」按「編輯資料」再填一次。");
      }
    }
    onCreated({ appName: name, key: data.key, mode: "new", warnings });
  }

  return (
    <Dialog
      title="新增軟體"
      onClose={onClose}
      onSubmit={submit}
      dirty={Object.values(form).some((v) => v.trim() !== "")}
      footer={
        <>
          <DialogClose />
          <DialogSubmit loadingLabel="產生金鑰中…">新增並產生金鑰</DialogSubmit>
        </>
      }
    >
      <p>每個要用 AI 的軟體新增一個，會拿到一把專屬的金鑰，花多少錢就分開算。</p>
      <Field label="軟體名稱" required error={nameError} hint="取一個你認得的名字，之後不能改。例如 my-chatbot。">
        <input id="new-app-name" value={form.name} onChange={set("name")} autoComplete="off" data-autofocus />
      </Field>
      <Disclosure title="進階設定" hint="都可以先不填，之後再補">
        <Field label="描述" hint="這個軟體是做什麼的。">
          <input value={form.description} onChange={set("description")} autoComplete="off" />
        </Field>
        <Field label="看板名" hint="有用「專案看板」才填：看板上那張卡片的名字。填了，卡片上才會顯示花費。">
          <input value={form.board} onChange={set("board")} autoComplete="off" />
        </Field>
        <Field label="帳單標籤" hint="有匯入 GCP 帳單才填：軟體送給 Google 的 client_id。多個用逗號分開。">
          <input value={form.tags} onChange={set("tags")} autoComplete="off" />
        </Field>
      </Disclosure>
    </Dialog>
  );
}
