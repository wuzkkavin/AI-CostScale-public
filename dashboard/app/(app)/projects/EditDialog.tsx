"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, DialogClose, DialogSubmit, Disclosure, Field, FieldGrid, Notice } from "@/components/ui";
import { hasChanges, parseTags } from "@/lib/board-edit";
import { cardEdit, rebase, sendCardEdit } from "@/lib/board-send";
import { isGithubCard, STATUSES, type BoardStatus, type EditableCard } from "@/lib/board-view";
import { sendJson } from "@/lib/subs-send";

/** 新增或編輯一張卡片。GitHub 專案儲存時會寫回它的進度檔。 */
export default function EditDialog({
  initial,
  moveTo,
  categories,
  appOptions,
  listsFailed,
  onClose,
  onSaved,
}: {
  initial: EditableCard;
  /** 從「移動」過來時，先幫忙選好的狀態。 */
  moveTo?: BoardStatus;
  categories: string[];
  appOptions: string[];
  listsFailed: boolean;
  onClose: () => void;
  /** notice：存好了，但有一部分要說明。 */
  onSaved: (title: string, notice?: string) => void;
}) {
  const [c, setC] = useState<EditableCard>({ ...initial, status: moveTo ?? initial.status });
  const [tagsText, setTagsText] = useState(initial.tags.join(", "));
  const [nameError, setNameError] = useState<string | null>(null);
  /** 使用者看到的內容。發生衝突後，那幾欄換成別處的最新內容。 */
  const [seen, setSeen] = useState<EditableCard>(initial);
  const [conflict, setConflict] = useState<string | null>(null);
  const router = useRouter();
  const isNew = !initial.id;
  const dirty = hasChanges([initial, initial.tags.join(", ")], [c, tagsText]);
  const set = (patch: Partial<EditableCard>) => setC((prev) => ({ ...prev, ...patch }));
  const setRow = <K extends "links" | "cycles">(key: K, i: number, patch: Partial<EditableCard[K][number]>) =>
    setC((prev) => ({ ...prev, [key]: prev[key].map((row, j) => (j === i ? { ...row, ...patch } : row)) }));

  async function save() {
    if (!c.name.trim()) {
      setNameError("請填專案名稱。");
      return false;
    }
    setConflict(null);
    let notice: string | undefined;
    if (initial.id) {
      // 只送改過的欄位；沒改任何內容就不送，免得把別處剛更新的進度蓋回舊的。
      const edit = cardEdit(seen, c, tagsText);
      if (!edit) return;
      const r = await sendCardEdit(initial.id, edit);
      if (r.conflicts) {
        setSeen(rebase(seen, r.conflicts));
        setConflict(r.message);
        router.refresh();
        return false;
      }
      notice = r.notice;
    } else {
      await sendJson("/api/board/cards", "POST", { ...c, tags: parseTags(tagsText) });
    }
    onSaved(c.title.trim() || c.name.trim(), notice);
  }

  // 卡片上有、清單裡沒有的工具也要列出來，不然看不到也取消不掉。
  const tools = [...new Set([...appOptions, ...initial.apps])];

  const more = (
    <div className="pb-form">
      <FieldGrid>
        <Field label="所在電腦" hint="在哪一台電腦上開發。">
          <input value={c.host} onChange={(e) => set({ host: e.target.value })} placeholder="例如 office-pc" />
        </Field>
        <Field label="專案資料夾" hint="填了，卡片上才會有「開啟」。">
          <input value={c.path} onChange={(e) => set({ path: e.target.value })} placeholder="例如 D:\專案\記帳" />
        </Field>
      </FieldGrid>
      <fieldset className="pb-set">
        <legend>用哪些工具開啟</legend>
        {listsFailed ? <p className="pb-bad">工具清單讀取失敗，這裡只列出卡片上已經有的。</p> : null}
        {tools.length === 0 && !listsFailed ? (
          <p className="pb-note">還沒有工具清單。到「看板設定」的「開啟工具」新增。</p>
        ) : (
          <div className="pb-checks">
            {tools.map((a) => (
              <Field key={a} label={a}>
                <input
                  type="checkbox"
                  checked={c.apps.includes(a)}
                  onChange={(e) => set({ apps: e.target.checked ? [...c.apps, a] : c.apps.filter((x) => x !== a) })}
                />
              </Field>
            ))}
          </div>
        )}
      </fieldset>
      <fieldset className="pb-set">
        <legend>開發週期</legend>
        <p className="pb-note">結束日空白代表還在進行。</p>
        {c.cycles.map((cy, i) => (
          <div className="pb-row" key={i}>
            <input className="ui-input" type="date" aria-label={`第 ${i + 1} 段開始日`} value={cy.start} onChange={(e) => setRow("cycles", i, { start: e.target.value })} />
            <input className="ui-input" type="date" aria-label={`第 ${i + 1} 段結束日`} value={cy.end} onChange={(e) => setRow("cycles", i, { end: e.target.value })} />
            <input className="ui-input" aria-label={`第 ${i + 1} 段做了什麼`} placeholder="這段做了什麼" value={cy.note} onChange={(e) => setRow("cycles", i, { note: e.target.value })} />
            <Button size="sm" aria-label={`移除第 ${i + 1} 段週期`} onClick={() => set({ cycles: c.cycles.filter((_, j) => j !== i) })}>
              移除
            </Button>
          </div>
        ))}
        <Button size="sm" onClick={() => set({ cycles: [...c.cycles, { start: "", end: "", note: "" }] })}>
          新增一段週期
        </Button>
      </fieldset>
      <fieldset className="pb-set">
        <legend>相關連結</legend>
        <p className="pb-note">例如線上版網址。新增的連結沒填網址不會儲存；把原本的網址清空，等於移除那一個。</p>
        {c.links.map((l, i) => (
          <div className="pb-row pb-row-link" key={i}>
            <input className="ui-input" aria-label={`第 ${i + 1} 個連結的名稱`} placeholder="名稱" value={l.label} onChange={(e) => setRow("links", i, { label: e.target.value })} />
            <input className="ui-input" aria-label={`第 ${i + 1} 個連結的網址`} placeholder="https://…" value={l.url} onChange={(e) => setRow("links", i, { url: e.target.value })} />
            <Button size="sm" aria-label={`移除第 ${i + 1} 個連結`} onClick={() => set({ links: c.links.filter((_, j) => j !== i) })}>
              移除
            </Button>
          </div>
        ))}
        <Button size="sm" onClick={() => set({ links: [...c.links, { label: "", url: "" }] })}>
          新增連結
        </Button>
      </fieldset>
      <Field label="標籤" hint="用逗號或頓號分開。搜尋時找得到。">
        <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
      </Field>
    </div>
  );

  return (
    <Dialog
      title={isNew ? "新增專案" : `編輯「${initial.title}」`}
      size="lg"
      onClose={onClose}
      onSubmit={save}
      dirty={dirty}
      error={conflict?.split("\n").map((line, i) => <p key={i}>{line}</p>)}
      footer={
        <>
          <DialogClose />
          <DialogSubmit>{isNew ? "新增專案" : "儲存"}</DialogSubmit>
        </>
      }
    >
      <div className="pb-form">
        {moveTo && moveTo !== initial.status ? (
          <Notice tone="info">狀態已經幫你選成「待設計」，按「儲存」才會生效。</Notice>
        ) : null}
        {isGithubCard(initial.id) ? (
          <Notice tone="warn">
            這是 GitHub 上的專案。按「儲存」會直接改掉 {initial.id} 的進度檔，只改你動過的欄位。
          </Notice>
        ) : null}
        <FieldGrid>
          <Field
            label="專案名稱"
            required={isNew}
            error={nameError}
            hint={isNew ? "建立後不能改。要顯示花費，軟體的「看板名」要和這個一字不差。" : "建立後不能改。"}
          >
            <input
              value={c.name}
              disabled={!isNew}
              onChange={(e) => {
                setNameError(null);
                set({ name: e.target.value });
              }}
            />
          </Field>
          <Field label="顯示標題" hint="卡片上的大字。空白就用專案名稱。">
            <input value={c.title} onChange={(e) => set({ title: e.target.value })} />
          </Field>
          <Field label="狀態">
            <select value={c.status} onChange={(e) => set({ status: e.target.value })}>
              {STATUSES.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="分類" hint="選項在「看板設定」新增。" error={listsFailed ? "分類清單讀取失敗，請重新整理這一頁再選。" : null}>
            <select value={c.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="">未分類</option>
              {[...new Set([...categories, c.category].filter(Boolean))].map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </Field>
        </FieldGrid>
        <Field label="一句話說明" hint="會顯示在卡片上。">
          <textarea rows={2} value={c.summary} onChange={(e) => set({ summary: e.target.value })} />
        </Field>
        <Field
          label="進度"
          hint={`現在做到哪、還差什麼，建議 500 字內。目前 ${c.progress.length} 字${
            c.progress.length > 500 ? "，超過建議長度，完整紀錄請放在專案自己的檔案" : ""
          }。`}
        >
          <textarea rows={5} value={c.progress} onChange={(e) => set({ progress: e.target.value })} />
        </Field>
        <Field label="備註" hint="留給你自己寫的。">
          <textarea rows={3} value={c.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
        <Disclosure title="更多欄位" hint="電腦與資料夾、開啟工具、週期、連結、標籤">
          {more}
        </Disclosure>
      </div>
    </Dialog>
  );
}
