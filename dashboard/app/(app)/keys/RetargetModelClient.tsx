"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Candidate } from "@/lib/keys-view";
import { Button, DataState, Dialog, DialogClose, DialogSubmit, Field, useToast } from "@/components/ui";
import RestartNotice from "./RestartNotice";
import { queueChange } from "./queue";

const STAGE_TEXT: Record<string, string> = {
  preview: "預覽版",
  experimental: "實驗版",
  inactive: "已停用",
};

type Props = {
  modelName: string;
  /** 目前打的模型，含供應商前綴，例如 vertex_ai/gemini-2.5-flash。 */
  currentBackend: string;
  /** 目前這一個屬於哪一類（文字、生圖、語音…）。null＝清單裡查不到。 */
  currentGroup: string | null;
  candidates: Candidate[];
  /** 一個可以換的都沒有時，是哪一種情況。 */
  noChoice: NoChoice;
};

/** no-list 清單還沒抓過、no-key-list 用到的金鑰拿不到清單、only-one 供應商只開放現在這一個。 */
type NoChoice = "no-list" | "no-key-list" | "only-one";

const NEXT_STEP: Record<NoChoice, { title: string; body: string; link: { href: string; label: string } }> = {
  "no-list": {
    title: "現在還不能換：供應商的模型清單還沒抓到",
    body: "清單每 6 小時自動更新一次，請晚一點再打開這裡。過了一天還是沒有，請照說明檢查抓清單的排程有沒有在執行。",
    link: { href: "/manual#swap-model", label: "看說明" },
  },
  "no-key-list": {
    title: "現在還不能換：這個模型用的金鑰拿不到清單",
    body: "關閉之後，到上面的「供應商金鑰」看這把金鑰的狀態。寫「已失效」就新增一把新的；其他狀態等下次檢查，清單每 6 小時更新一次。",
    link: { href: "/manual#key-status", label: "看每種狀態的意思" },
  },
  "only-one": {
    title: "沒有別的模型可以換",
    body: "供應商只開放現在這一個給這把金鑰。想用別家的模型，請關閉之後按「新增供應商金鑰」，開一個新的模型名稱。",
    link: { href: "/manual#add-key", label: "看怎麼新增" },
  },
};

/**
 * 把一個模型名稱換成打別的模型。
 * 用挑的，不讓人打字：打錯一個字，設定檔看起來完全正常，要等有人呼叫才會發現。
 */
export default function RetargetModelClient(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} aria-label={`換掉「${props.modelName}」的實際模型`}>
        換掉
      </Button>
      {open ? <RetargetDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function RetargetDialog({ modelName, currentBackend, currentGroup, candidates, noChoice, onClose }: Props & { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [picked, setPicked] = useState("");
  const [showAll, setShowAll] = useState(false);

  // 供應商前綴沿用現在的：換前綴等於換供應商，計費與金鑰會一起換掉，不該藏在這裡。
  const prefix = currentBackend.slice(0, currentBackend.indexOf("/") + 1);
  const currentId = currentBackend.slice(prefix.length);
  const sameGroup = currentGroup ? candidates.filter((c) => c.group === currentGroup) : candidates;
  const otherCount = candidates.length - sameGroup.length;
  const shown = showAll ? candidates : sameGroup;
  const canPick = shown.some((c) => c.id !== currentId);

  const anyChoice = candidates.some((c) => c.id !== currentId);

  // 打開時把目前這一個捲到中間。只捲清單，不動對話框本身。
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>("[data-current]");
    if (list && el) list.scrollTop = el.offsetTop - (list.clientHeight - el.offsetHeight) / 2;
  }, [showAll]);

  if (!anyChoice) {
    const next = NEXT_STEP[noChoice];
    return (
      <Dialog title={`換掉「${modelName}」的實際模型`} onClose={onClose} footer={<DialogClose>關閉</DialogClose>}>
        <p>
          現在是 <code className="keys-code">{currentId}</code>。
        </p>
        <DataState kind="setup" title={next.title} link={next.link}>
          {next.body}
        </DataState>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={`把「${modelName}」換成哪個模型？`}
      size="lg"
      onClose={onClose}
      dirty={picked !== ""}
      onSubmit={async () => {
        if (!picked) return false;
        await queueChange({ op: "retarget", modelName, backendModel: prefix + picked });
        toast.success(`「${modelName}」換成 ${picked}，已排隊等候套用。結果看「套用紀錄」。`);
        router.refresh();
      }}
      footer={
        <>
          <DialogClose />
          <DialogSubmit disabledReason={picked ? null : canPick ? "先在清單選一個模型。" : "這一類沒有別的模型，先勾選「也列出其他類」。"}>
            換成這個模型
          </DialogSubmit>
        </>
      }
    >
      <p>
        現在是 <code className="keys-code">{currentId}</code>
        {currentGroup ? `，屬於「${currentGroup}」類` : ""}。換掉之後，所有填「{modelName}
        」的軟體都會改用新的模型，軟體那邊不用改；有好幾把金鑰輪流時也會一起換。
      </p>
      {otherCount > 0 ? (
        <Field
          label={`也列出其他類的 ${otherCount} 個模型`}
          hint="換成不同類的模型，軟體多半會直接壞掉，確定再選。"
        >
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => {
              setShowAll(e.target.checked);
              // 收起其他類時，選到的那一個若跟著消失就要取消，不能送出看不見的選擇。
              if (!e.target.checked && !sameGroup.some((c) => c.id === picked)) setPicked("");
            }}
          />
        </Field>
      ) : null}
      {canPick ? null : (
        <p>「{currentGroup}」類沒有別的模型可以換。真的要換成其他類，請先勾選上面的「也列出其他類」。</p>
      )}
      {shown.length === 0 ? null : (
        <div className="keys-pick" ref={listRef} role="radiogroup" aria-label="可以換的模型">
          {shown.map((c) => {
            const now = c.id === currentId;
            const notes = [
              showAll || c.group !== currentGroup ? c.group : null,
              ...c.tags,
              STAGE_TEXT[c.stage] ?? null,
            ].filter(Boolean);
            return (
              <label key={c.id} className={now ? "keys-pick-row keys-pick-now" : "keys-pick-row"} data-current={now || undefined}>
                <input
                  type="radio"
                  name="retarget"
                  checked={picked === c.id}
                  onChange={() => setPicked(c.id)}
                  disabled={now}
                />
                <span>
                  <code>{c.id}</code>
                  {now ? <strong>（目前使用中）</strong> : null}
                  {notes.length > 0 ? <small>{notes.join("、")}</small> : null}
                  {c.expires ? (
                    <small className={`keys-date${c.soon ? " keys-bad" : ""}`}>{c.expires} 停用</small>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {canPick ? <RestartNotice /> : null}
    </Dialog>
  );
}
