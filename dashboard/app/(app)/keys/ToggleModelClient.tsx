"use client";

import { useRouter } from "next/navigation";
import { Button, Notice, useConfirm, useToast } from "@/components/ui";
import RestartNotice from "./RestartNotice";
import { queueChange } from "./queue";

function useQueue() {
  const router = useRouter();
  const toast = useToast();
  return (text: string) => {
    toast.success(`${text}已排隊等候套用。結果看「套用紀錄」。`);
    router.refresh();
  };
}

/** 停用一個模型名稱。設定留在主機上，可以再啟用。 */
export function DisableModelClient({
  modelName,
  apps,
  calls,
  wildcard,
}: {
  modelName: string;
  /** 金鑰可以用這個模型的軟體。null＝讀不到。 */
  apps: string[] | null;
  /** 最近 7 天的呼叫次數。null＝讀不到。 */
  calls: number | null;
  /** 停用後會接走這個名稱的萬用規則。 */
  wildcard: string | null;
}) {
  const confirm = useConfirm();
  const queued = useQueue();

  async function disable() {
    const done = await confirm({
      title: `停用「${modelName}」？`,
      body: (
        <>
          {wildcard ? (
            <Notice tone="warn" title="停用之後，軟體還是有機會打得通">
              這個名稱也符合萬用規則 <code>{wildcard}</code>，請求會改走那一條。供應商有同名的模型時照樣能用、照樣計費。要完全擋下，請先到「軟體」頁取消勾選這個模型，再回來停用。
            </Notice>
          ) : (
            <p>用到這個名稱的軟體會立刻失敗，要改用別的模型。設定會留著，之後可以在「已停用的模型」再啟用。</p>
          )}
          <p>
            {calls === null
              ? "暫時讀不到最近 7 天有沒有人在用，請先不要停用。"
              : calls === 0
                ? "最近 7 天沒有人用過。"
                : `最近 7 天用了 ${calls.toLocaleString("en-US")} 次。`}
            {apps === null
              ? "也讀不到哪些軟體可以用它。"
              : apps.length === 0
                ? "沒有軟體可以用它。"
                : `可以用它的軟體有 ${apps.length} 個：${apps.slice(0, 8).join("、")}${apps.length > 8 ? "等" : ""}。`}
          </p>
          <RestartNotice />
        </>
      ),
      confirmLabel: "停用模型",
      danger: true,
      action: () => queueChange({ op: "disable", modelName }),
    });
    if (done) queued(`停用「${modelName}」`);
  }

  return (
    <Button size="sm" variant="danger" onClick={() => void disable()} aria-label={`停用「${modelName}」`}>
      停用
    </Button>
  );
}

export function EnableModelClient({ modelName }: { modelName: string }) {
  const confirm = useConfirm();
  const queued = useQueue();

  async function enable() {
    const done = await confirm({
      title: `重新啟用「${modelName}」？`,
      body: (
        <>
          <p>用停用前的設定放回閘道。可以用它的軟體不用改，就能再用。</p>
          <RestartNotice />
        </>
      ),
      confirmLabel: "啟用模型",
      action: () => queueChange({ op: "enable", modelName }),
    });
    if (done) queued(`啟用「${modelName}」`);
  }

  return (
    <Button size="sm" onClick={() => void enable()} aria-label={`啟用「${modelName}」`}>
      啟用
    </Button>
  );
}
