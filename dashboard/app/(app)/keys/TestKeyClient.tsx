"use client";

import { useState } from "react";
import { Button, Dialog, DialogClose, DialogSubmit, Field, Notice } from "@/components/ui";
import type { KeyTestResult } from "@/lib/key-test";

const TONE = { ok: "success", invalid: "error", quota: "warn", model: "warn", unsure: "warn" } as const;

/** 用這把金鑰真的問一次模型，看供應商收不收。 */
export default function TestKeyClient({
  envName,
  modelNames,
}: {
  envName: string;
  /** 可以測的模型名稱。空的代表這把金鑰只用在圖片、影片、語音，或萬用規則。 */
  modelNames: string[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} aria-label={`測試 ${envName}`}>
        測試
      </Button>
      {open ? <TestDialog envName={envName} modelNames={modelNames} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function TestDialog({ envName, modelNames, onClose }: { envName: string; modelNames: string[]; onClose: () => void }) {
  const [modelName, setModelName] = useState(modelNames[0] ?? "");
  const [result, setResult] = useState<KeyTestResult | null>(null);

  async function run() {
    setResult(null);
    const res = await fetch("/api/upstream-keys/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ envName, modelName }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `測試失敗（${res.status}）`);
    setResult(data.result);
    // 視窗留著，結果就在按鈕旁邊
    return false;
  }

  if (modelNames.length === 0) {
    return (
      <Dialog title={`測試 ${envName}`} size="sm" onClose={onClose} footer={<DialogClose autoFocus>知道了</DialogClose>}>
        <p>這把金鑰用到的都不能測：圖片、影片與語音模型一測就會真的產生內容並計費，萬用規則則沒有固定的模型可以測。</p>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={`測試 ${envName}`}
      onClose={onClose}
      onSubmit={run}
      footer={
        <>
          <DialogClose>關閉</DialogClose>
          <DialogSubmit>{result ? "再測一次" : "開始測試"}</DialogSubmit>
        </>
      }
    >
      <p>
        用這把金鑰問模型一句很短的話，看供應商有沒有回應。會用掉一次額度，付費金鑰會有極小的費用。閘道不會重新啟動，軟體不受影響。
      </p>
      {modelNames.length > 1 ? (
        <Field label="用哪個模型測" hint="同一把金鑰，不同模型的結果會不一樣。">
          <select
            value={modelName}
            onChange={(e) => {
              setModelName(e.target.value);
              setResult(null);
            }}
          >
            {modelNames.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p>
          用 <code>{modelName}</code> 測。
        </p>
      )}
      <div role="status">
        {result ? (
          <Notice tone={TONE[result.verdict]} title={result.title}>
            {result.text}
          </Notice>
        ) : null}
      </div>
    </Dialog>
  );
}
