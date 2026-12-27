"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { nextEnvName, nextIndexedName } from "@/lib/env-name";
import { providerIdOfBackend } from "@/lib/apps-upstream";
import { Button, Dialog, DialogClose, DialogSubmit, Disclosure, Field, Notice, useToast } from "@/components/ui";
import RestartNotice from "./RestartNotice";
import { queueChange } from "./queue";

/**
 * 新增供應商金鑰。
 *
 * 這裡只把請求排進佇列，不直接改設定檔、不重啟閘道；那些由主機端的
 * apply-upstream-key.py 做，理由見 /api/upstream-keys 的註解。
 */

type Option = {
  modelName: string;
  backendModel: string;
  provider: string;
  pricing: string;
  /** 連沒填的格子也在內，取新代號時才不會重複。 */
  envNames: string[];
  /** 真的有填的金鑰有幾把。 */
  keyCount: number;
};

const PROVIDERS = [
  { id: "gemini", label: "Google AI Studio（Gemini）" },
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic（Claude）" },
  { id: "groq", label: "Groq" },
  { id: "openrouter", label: "OpenRouter" },
];

/** 供應商 → LiteLLM 的後端前綴。要跟主機端腳本的 PROVIDERS 對得起來。 */
const PREFIX: Record<string, string> = {
  gemini: "gemini/",
  openai: "openai/",
  anthropic: "anthropic/",
  groq: "groq/",
  openrouter: "openrouter/",
};

/** 下拉選單裡代表「開一個新的模型名稱」的值。用兩個底線包起來，避免撞到真的名稱。 */
const NEW_GROUP = "__new__";

export type CatalogModel = { id: string; group: string; stage: string; expires: string };

type Props = {
  options: Option[];
  /** 全站已使用的環境變數名。建議值要避開全部，不是只避開同一個模型名稱。 */
  usedEnvNames: string[];
  /** 每個供應商現在有哪些模型。用挑的，因為打錯一個字要等到有人呼叫才會發現。 */
  catalogs: Record<string, CatalogModel[]>;
};

export default function AddUpstreamKeyClient(props: Props) {
  const [open, setOpen] = useState(false);
  // 頁面資料要等主機套用完才更新，在那之前再新增一把會建議同一個代號，所以先記著。
  const [queued, setQueued] = useState<string[]>([]);
  const used = useMemo(() => [...props.usedEnvNames, ...queued], [props.usedEnvNames, queued]);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        新增供應商金鑰
      </Button>
      {open ? (
        <AddKeyDialog
          {...props}
          usedEnvNames={used}
          onQueued={(name) => setQueued((prev) => [...prev, name])}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

type FieldName = "key" | "newName" | "newModel" | "envVar";

function AddKeyDialog({
  options,
  usedEnvNames,
  catalogs,
  onQueued,
  onClose,
}: Props & { onQueued: (envVar: string) => void; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  // 認不出供應商的模型（例如用服務帳戶的 Vertex）沒辦法用金鑰加進去，不列出來，但要講明。
  const groups = useMemo(() => options.filter((o) => providerIdOfBackend(o.backendModel) !== null), [options]);
  const unlisted = useMemo(() => {
    const listed = new Set(groups.map((o) => o.modelName));
    return [...new Set(options.map((o) => o.modelName).filter((n) => !listed.has(n)))];
  }, [options, groups]);
  const groupsOf = (p: string) => groups.filter((o) => providerIdOfBackend(o.backendModel) === p);
  const firstOf = (p: string) => groupsOf(p)[0]?.modelName ?? NEW_GROUP;

  const [provider, setProvider] = useState("gemini");
  const [modelName, setModelName] = useState(() => firstOf("gemini"));
  const [newName, setNewName] = useState("");
  const [newModel, setNewModel] = useState("");
  const [newPricing, setNewPricing] = useState("payg");
  const [typedEnvVar, setTypedEnvVar] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [rpm, setRpm] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  /** 主機端清單抓不到的供應商，用貼上的金鑰當場讀到的清單。 */
  const [fetched, setFetched] = useState<Record<string, CatalogModel[]>>({});
  const [readMsg, setReadMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const isNew = modelName === NEW_GROUP;
  // 選單只列這家供應商的模型名稱，供應商和模型不會對不上。
  const choices = groupsOf(provider);
  const chosen = choices.find((o) => o.modelName === modelName) ?? null;
  const hostHasCatalog = (catalogs[provider] ?? []).length > 0;
  const catalog = hostHasCatalog ? catalogs[provider] : (fetched[provider] ?? []);
  const catalogByGroup = [...Map.groupBy(catalog, (c) => c.group)];

  // 換模型就跟著換建議的代號；人改過那一格之後就不再覆蓋。
  const suggestedEnvVar = isNew
    ? nextIndexedName(`${provider.toUpperCase()}_KEY_`, usedEnvNames)
    : chosen
      ? nextEnvName(chosen.envNames, usedEnvNames)
      : "";
  const envVar = typedEnvVar ?? suggestedEnvVar;

  const clearError = (name: FieldName) => setErrors((prev) => ({ ...prev, [name]: undefined }));

  /** 第一把金鑰進來之前主機端一定沒有清單，所以用貼上的金鑰直接問供應商。 */
  async function loadModels() {
    setReadMsg(null);
    if (!apiKey.trim()) {
      setErrors((prev) => ({ ...prev, key: "先貼上金鑰，才讀得到模型清單。" }));
      return;
    }
    try {
      const res = await fetch("/api/upstream-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "list-models", provider, key: apiKey.trim() }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setReadMsg({ tone: "error", text: d.error ?? `讀取失敗（${res.status}）` });
        return;
      }
      const models: CatalogModel[] = Array.isArray(d.models) ? d.models : [];
      setFetched((cur) => ({ ...cur, [provider]: models }));
      setReadMsg(
        models.length === 0
          ? { tone: "error", text: "這把金鑰可以用，但供應商回的模型清單是空的。" }
          : { tone: "success", text: `讀到 ${models.length} 個模型，請在「實際模型」選一個。` }
      );
    } catch {
      setReadMsg({ tone: "error", text: "連不上 AI CostScale，請確認網路後再試一次。" });
    }
  }

  function check(): Partial<Record<FieldName, string>> {
    const e: Partial<Record<FieldName, string>> = {};
    if (!apiKey.trim()) e.key = "請貼上供應商給你的那一串金鑰。";
    if (isNew) {
      if (!newName.trim()) e.newName = "請取一個名稱，軟體呼叫時要填的就是它。";
      else if (options.some((o) => o.modelName === newName.trim())) {
        e.newName = `「${newName.trim()}」已經有了。要加進去，請在上面的選單直接選它。`;
      }
      if (!newModel) {
        e.newModel =
          catalog.length === 0 ? "還沒有清單。貼上金鑰後，按「用這把金鑰讀取模型」。" : "請選一個模型。";
      }
    }
    if (!envVar.trim()) e.envVar = "請填一個代號，例如 GEMINI_KEY_1。";
    return e;
  }

  async function submit() {
    const found = check();
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      if (found.envVar) setAdvanced(true);
      return false;
    }
    await queueChange({
      provider,
      modelName: isNew ? newName.trim() : modelName,
      backendModel: isNew ? PREFIX[provider] + newModel : chosen?.backendModel,
      newGroup: isNew,
      envVar: envVar.trim(),
      key: apiKey.trim(),
      rpm: rpm ? Number(rpm) : 0,
      pricingType: isNew ? newPricing : chosen?.pricing,
    });
    onQueued(envVar.trim());
    toast.success("金鑰檢查通過，已排隊等候套用，一分鐘內開始，結果看「套用紀錄」。");
    router.refresh();
  }

  return (
    <Dialog
      title="新增供應商金鑰"
      size="lg"
      onClose={onClose}
      onSubmit={submit}
      dirty={Boolean(apiKey || newName || newModel || rpm || typedEnvVar !== null)}
      footer={
        <>
          <DialogClose />
          <DialogSubmit loadingLabel="檢查金鑰中…">檢查並新增</DialogSubmit>
        </>
      }
    >
      <Field label="供應商" hint="這把金鑰是在哪一家申請的。">
        <select
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value);
            setModelName(firstOf(e.target.value));
            // 不清掉的話，會送出兩家湊起來的模型名。
            setNewModel("");
            setTypedEnvVar(null);
            setReadMsg(null);
            setErrors({});
          }}
        >
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label="金鑰" required error={errors.key} hint="送出前會先向供應商確認能不能用，不能用就不會儲存。">
        <input
          type="password"
          value={apiKey}
          onChange={(e) => {
            setApiKey(e.target.value);
            clearError("key");
          }}
          placeholder="貼上金鑰"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>

      <Field
        label="加到哪個模型名稱"
        hint={
          <>
            {isNew
              ? "自己取名字、自己挑模型。"
              : chosen?.keyCount === 0
                ? "這個模型還沒有能用的金鑰，加進去就能用。"
                : "加進去之後，會和原有的金鑰輪流使用，打的是同一個模型。"}
            {unlisted.length > 0 ? ` 另有 ${unlisted.length} 個模型名稱不能用金鑰新增，所以沒有列出：${unlisted.join("、")}。` : ""}
          </>
        }
      >
        <select
          value={modelName}
          onChange={(e) => {
            setModelName(e.target.value);
            setTypedEnvVar(null);
            setErrors({});
          }}
        >
          {choices.map((o) => (
            <option key={o.modelName} value={o.modelName}>
              {o.modelName}：{o.backendModel.slice(o.backendModel.indexOf("/") + 1)}（{o.keyCount > 0 ? `現有 ${o.keyCount} 把` : "還沒填金鑰"}）
            </option>
          ))}
          <option value={NEW_GROUP}>＋ 開一個新的模型名稱</option>
        </select>
      </Field>

      {isNew ? (
        <>
          <Field label="新的模型名稱" required error={errors.newName} hint="軟體呼叫時要填的就是這個名字。">
            <input
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                clearError("newName");
              }}
              placeholder="例：gemini-smart-2"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          {!hostHasCatalog ? (
            <div className="keys-read">
              <Button onClick={loadModels} loadingLabel="讀取中…">
                用這把金鑰讀取模型
              </Button>
              {readMsg ? <Notice tone={readMsg.tone}>{readMsg.text}</Notice> : null}
            </div>
          ) : null}
          <Field label="實際模型" required error={errors.newModel}>
            <select
              value={newModel}
              onChange={(e) => {
                setNewModel(e.target.value);
                clearError("newModel");
              }}
            >
              <option value="">{catalog.length === 0 ? "還沒有清單，請先按上面的按鈕讀取" : "請選擇"}</option>
              {catalogByGroup.map(([g, items]) => (
                <optgroup key={g} label={g}>
                  {items.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.id}
                      {c.stage === "preview" ? "（預覽版）" : ""}
                      {c.expires ? `（${c.expires} 停用）` : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="計費方式">
            <select value={newPricing} onChange={(e) => setNewPricing(e.target.value)}>
              <option value="payg">隨用隨付</option>
              <option value="free">免費額度</option>
            </select>
          </Field>
        </>
      ) : null}

      <Disclosure title="其他設定" hint="不用改也能新增" open={advanced} onOpenChange={setAdvanced}>
        <Field label="每分鐘最多幾次" unit="次" hint="選填。不填就不限制。">
          <input value={rpm} onChange={(e) => setRpm(e.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" />
        </Field>
        <Field label="金鑰代號" error={errors.envVar} hint="清單上用來分辨是哪一把，已經自動取好。">
          <input
            value={envVar}
            onChange={(e) => {
              setTypedEnvVar(e.target.value.toUpperCase());
              clearError("envVar");
            }}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
      </Disclosure>

      <RestartNotice />
    </Dialog>
  );
}
