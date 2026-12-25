"use client";

import { useState } from "react";
import { Button, Dialog, DialogClose, DialogSubmit, Disclosure, Field, Notice, useToast } from "@/components/ui";
import { allowedForRequest, initialModelPick, modelEditBlockReason } from "@/lib/apps-models";
import { hasChanges } from "@/lib/board-edit";
import { groupDeployments, KIND_HINT } from "@/lib/model-kind";
import { callApi, type AppView, type Gateway } from "./shared";

/** 一個軟體可以用哪些模型、預設用哪一個。訂閱額度不在這裡設定。 */
export function ModelsDialog({
  app,
  gateway,
  onSaved,
  onClose,
}: {
  app: AppView;
  gateway: Gateway;
  onSaved: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  // 只勾清單裡有的名字。openrouter-* 這種萬用名稱沒有勾選框，
  // 帶著它送出會被伺服器當成不認得的名字，而且人取消不掉。
  const [start] = useState(() =>
    initialModelPick(
      app.models?.allowed ?? [],
      gateway.models,
      app.models?.defaultModel ?? null,
      app.models?.restricted ?? true
    )
  );
  const [picked, setPicked] = useState(start.selected);
  const [preferred, setPreferred] = useState(start.defaultModel);
  const block = modelEditBlockReason(gateway.models, app.models);
  const wildcards = (app.models?.allowed ?? []).filter((m) => m.includes("*"));
  const onlySubs = start.unmatched.length === 0 && app.models?.restricted && app.models.allowed.length === 0;

  function toggle(model: string, on: boolean) {
    setPicked((prev) => (on ? [...prev, model] : prev.filter((m) => m !== model)));
    // 預設模型被取消勾選時一起清掉，否則伺服器會拒絕儲存。
    if (!on && model === preferred) setPreferred("");
  }

  async function save() {
    const data = await callApi<{ allowed: string[]; defaultModel: string | null; aliasName: string }>(
      `/api/apps/${app.id}/models`,
      "PUT",
      {
        allowed: allowedForRequest(picked, gateway.models, app.models?.restricted ?? true),
        defaultModel: preferred || null,
      }
    );
    toast.success(
      `「${app.name}」現在可以用 ${data.allowed.length} 個模型` +
        (data.defaultModel ? `，預設是 ${data.defaultModel}（軟體填 ${data.aliasName} 就會用它）。` : "，沒有設預設模型。")
    );
    onSaved();
  }

  return (
    <Dialog
      size="lg"
      title={`「${app.name}」可以用哪些模型`}
      onClose={onClose}
      onSubmit={save}
      dirty={!block && hasChanges([[...start.selected].sort(), start.defaultModel], [[...picked].sort(), preferred])}
      footer={
        <>
          <DialogClose />
          <DialogSubmit
            disabledReason={block ? "現在讀不到設定，不能修改。" : picked.length === 0 ? "至少勾一個模型才能儲存。" : null}
          >
            儲存可用模型
          </DialogSubmit>
        </>
      }
    >
      {block ? (
        <Notice tone="error">{block}</Notice>
      ) : (
        <>
          <p>有勾的才能用。沒勾的模型，這個軟體送出請求時會被閘道拒絕。</p>
          {onlySubs ? (
            <Notice tone="warn">
              這個軟體目前只開放訂閱額度，所以下面都沒有勾。要讓它也能用這些模型，勾選後儲存；不需要就按「取消」。
            </Notice>
          ) : null}
          {start.unmatched.length > 0 ? (
            <Notice tone="warn">
              這個軟體原本能用的 <code className="apps-mono">{start.unmatched.join("、")}</code>{" "}
              不在閘道現在的模型清單裡，所以下面都沒有勾。請重新勾選，儲存後以這次勾的為準
              {wildcards.length > 0 ? "（帶 * 的萬用名稱仍會保留）" : ""}。
            </Notice>
          ) : null}
          {wildcards.length > 0 && start.unmatched.length === 0 ? (
            <Notice>
              另外還有萬用名稱 <code className="apps-mono">{wildcards.join("、")}</code>，儲存後會保留。
            </Notice>
          ) : null}

          <div className="apps-bar" role="group" aria-label="快速選取">
            <span>
              已勾 {picked.length} / {gateway.models.length}
            </span>
            <Button size="sm" onClick={() => setPicked(gateway.models)}>
              全部勾選
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setPicked([]);
                setPreferred("");
              }}
            >
              全部取消
            </Button>
          </div>
          {groupDeployments(gateway.models).map((g) => (
            <fieldset key={g.group} className="apps-models">
              <legend>
                {g.group}
                <span>{KIND_HINT[g.group]}</span>
              </legend>
              {g.items.map((m) => (
                <Field key={m} label={<code className="apps-mono">{m}</code>} hint={gateway.notes[m]}>
                  <input type="checkbox" checked={picked.includes(m)} onChange={(e) => toggle(m, e.target.checked)} />
                </Field>
              ))}
            </fieldset>
          ))}

          <Field
            label="預設模型（選填）"
            hint={
              <>
                設了之後，軟體的模型名稱填 <code className="apps-mono">default</code> 就會用它。以後要換模型只改這裡，軟體不用動。
              </>
            }
          >
            <select value={preferred} onChange={(e) => setPreferred(e.target.value)}>
              <option value="">不指定</option>
              {groupDeployments(picked).map((g) => (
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
          <p className="apps-hint">你的訂閱額度（Claude、Codex、Gemini）不在這裡設定，請用「設定訂閱額度」。這裡儲存不會動到它。</p>
          <Disclosure title="給工程師">
            <p>呼叫沒勾的模型會收到 HTTP 403。</p>
          </Disclosure>
        </>
      )}
    </Dialog>
  );
}
