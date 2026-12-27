"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, ButtonLink, Dialog, DialogClose, useConfirm, useToast } from "@/components/ui";
import RemoveKeyBody from "./RemoveKeyBody";
import { queueChange } from "./queue";
import type { usageState } from "@/lib/keys-view";

/**
 * 移除供應商金鑰：閘道不再使用它，主機上的那一行改成註解，內容留著。
 * 走的路徑跟新增一樣（排進佇列，由主機端套用），理由見 /api/upstream-keys。
 */
export default function RemoveUpstreamKeyClient({
  envName,
  tail,
  modelNames,
  blocked,
  usage,
}: {
  envName: string;
  tail: string | null;
  modelNames: string[];
  /** 不能移除的原因。按鈕照樣能按，按下去說明原因。 */
  blocked: { reason: string; link?: { href: string; label: string } } | null;
  /** 看不看得到這把金鑰的用量。看不到，或這一格還沒填，確認視窗要先講。 */
  usage: ReturnType<typeof usageState>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const [explain, setExplain] = useState(false);

  async function remove() {
    const done = await confirm({
      title: `移除 ${envName}${tail ? `（尾碼 ${tail}）` : ""}？`,
      body: <RemoveKeyBody usage={usage} modelNames={modelNames} />,
      confirmLabel: usage === "unfilled" ? "移除這一格" : "移除金鑰",
      danger: true,
      action: () => queueChange({ op: "remove", envVar: envName }),
    });
    if (!done) return;
    toast.success(`${envName} 的移除已排隊等候套用。結果看「套用紀錄」。`);
    router.refresh();
  }

  return (
    <>
      <Button
        size="sm"
        variant="danger"
        aria-label={`移除 ${envName}`}
        onClick={() => {
          if (blocked) setExplain(true);
          else void remove();
        }}
      >
        移除
      </Button>
      {explain && blocked ? (
        <Dialog
          title={`現在不能移除 ${envName}`}
          size="sm"
          onClose={() => setExplain(false)}
          footer={
            <>
              {blocked.link ? <ButtonLink href={blocked.link.href}>{blocked.link.label}</ButtonLink> : null}
              <DialogClose autoFocus>知道了</DialogClose>
            </>
          }
        >
          <p>{blocked.reason}</p>
        </Dialog>
      ) : null}
    </>
  );
}
