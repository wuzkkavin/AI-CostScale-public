"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, Dialog, DialogClose, Field, Notice, useConfirm } from "@/components/ui";
import { groupDeployments } from "@/lib/model-kind";
import { connectSnippet } from "@/lib/apps-view";
import { CopyButton, type Gateway } from "./shared";

export type IssuedKey = {
  appName: string;
  key: string;
  mode: "new" | "rotated";
  warnings: React.ReactNode[];
};

/** 金鑰只顯示這一次：複製、接下來改哪裡、怎麼確認接通。 */
export function KeyDialog({
  issued,
  gateway,
  models,
  resetModels,
  onClose,
}: {
  issued: IssuedKey;
  gateway: Gateway;
  /** 這個軟體能用的模型名稱。 */
  models: string[];
  /** 可用模型變回預設清單時給：提醒重新設定，並能直接打開那個視窗。 */
  resetModels?: { waiting: boolean; open: () => void };
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const { appName, key, mode, warnings } = issued;
  const groups = groupDeployments(models);
  // 範例優先挑免費的文字模型，第一次測試不花錢；沒有才用第一個。
  const text = groups.find((g) => g.group === "文字")?.items ?? [];
  const [model, setModel] = useState(
    () => text.find((m) => gateway.notes[m]?.includes("免費")) ?? text[0] ?? models[0] ?? ""
  );
  const [copied, setCopied] = useState(false);
  const snippet = connectSnippet(key, gateway.url, model);

  /** 離開就再也看不到金鑰，所以不管要關閉還是去別的視窗，沒複製過都先問。 */
  async function leaveTo(next: () => void) {
    const leave =
      copied ||
      (await confirm({
        title: "還沒複製金鑰，要關閉嗎？",
        body: "關掉之後，任何人都看不到這把金鑰。弄丟了只能重新簽發一把新的。",
        confirmLabel: "不複製，直接關閉",
        cancelLabel: "回去複製",
        danger: true,
      }));
    if (leave) next();
  }

  return (
    <Dialog
      size="lg"
      title={mode === "new" ? `「${appName}」新增好了，請複製金鑰` : `「${appName}」的新金鑰`}
      onClose={() => void leaveTo(onClose)}
      footer={<DialogClose>我已經存好，關閉</DialogClose>}
    >
      {warnings.map((w, i) => (
        <Notice key={i} tone="error">
          {w}
        </Notice>
      ))}
      <Notice tone="warn" title="這把金鑰只顯示這一次">
        系統沒有留底，關掉之後誰都看不到。請先複製，貼到安全的地方。
      </Notice>
      <div className="apps-key">
        <code className="apps-code">{key}</code>
        <CopyButton text={key} label="複製金鑰" variant="primary" autoFocus onCopied={() => setCopied(true)} />
      </div>
      {resetModels ? (
        <Notice
          tone="warn"
          title="請重新設定可用模型"
          action={
            <Button size="sm" loading={resetModels.waiting} loadingLabel="讀取中…" onClick={() => void leaveTo(resetModels.open)}>
              設定可用模型
            </Button>
          }
        >
          這把新金鑰現在用的是預設清單，不是你原本的設定。先複製金鑰，再按「設定可用模型」；按了之後，這個視窗會關掉。
        </Notice>
      ) : null}

      {mode === "rotated" ? (
        <p>
          把這個軟體裡<strong>每一個貼過舊金鑰的欄位</strong>都換成這一把。網址與模型名稱不用改，其他軟體不受影響。
        </p>
      ) : null}
      <section className="apps-step">
        <h3>{mode === "new" ? "接下來，到你的軟體改三個地方" : "接入資料（需要時再看）"}</h3>
        <ol>
          <li>
            <strong>金鑰</strong>：貼上面那一把。有好幾家供應商的欄位時，每一欄都貼同一把。
          </li>
          <li>
            <strong>網址</strong>（欄位常寫成 base URL）：
            {gateway.url ? (
              <>
                {" "}
                多數軟體填 <code className="apps-mono">{gateway.url}/v1</code>；用 Gemini 原生介面的填 <code className="apps-mono">{gateway.url}</code>。
              </>
            ) : (
              <>
                還沒設定閘道的對外網址，所以這裡顯示不出來。如果是你自己安裝的，照說明頁的
                <Link href="/manual#env" target="_blank">
                  「安裝時設定怎麼改」
                </Link>
                （會開新分頁）填上閘道網址。主機不是你在管的話，把那一段內容傳給管主機的人，請對方填好閘道網址。設定好之後，說明頁的
                <Link href="/manual#connect-4" target="_blank">
                  「到你的軟體改三個地方」
                </Link>
                會寫出完整網址，不用重新產生金鑰。
              </>
            )}
          </li>
          <li>
            <strong>模型名稱</strong>：
            {models.length > 0
              ? "填閘道上的名稱，不是供應商的原始型號。先從下面選一個試。"
              : "關掉這個視窗後，按這個軟體的「詳細」，看「可用模型」裡列的名稱。"}
          </li>
        </ol>
        {models.length > 0 ? (
          <Field label="範例要用哪個模型">
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {groups.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map((m) => (
                    <option key={m} value={m}>
                      {gateway.notes[m] ? `${m}（${gateway.notes[m]}）` : m}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
        ) : null}
        <pre className="apps-code apps-snippet">{snippet}</pre>
        <CopyButton text={snippet} label="複製整份接入資料" onCopied={() => setCopied(true)} />
        <p className="apps-hint">可以整份貼給寫程式的人或 AI 助手，請他照著改。裡面有金鑰，不要貼到公開的地方。</p>
      </section>

      <section className="apps-step">
        <h3>怎麼確認有接通</h3>
        <ol>
          <li>讓你的軟體用一次 AI，例如問它一句話。</li>
          <li>
            打開
            <a href="/usage/requests" target="_blank" rel="noreferrer">
              「用量明細」的「請求紀錄」
            </a>
            （會開新分頁），看到「{appName}」就是通了。用免費模型時花費會一直是 0，所以要看請求紀錄。
          </li>
          <li>沒看到的話，看你的軟體顯示什麼錯誤：401 是金鑰貼錯；403（沒有權限）是模型名稱不在可用清單裡；連不上是網址填錯。</li>
        </ol>
      </section>
    </Dialog>
  );
}
