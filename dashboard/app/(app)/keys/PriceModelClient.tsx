"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { parsePricePair } from "@/lib/apps-price";
import { priceView, tidyPrice } from "@/lib/keys-price";
import { hasChanges } from "@/lib/board-edit";
import { Button, Dialog, DialogClose, DialogSubmit, Field, FieldGrid, Notice, useConfirm, useToast } from "@/components/ui";
import RestartNotice from "./RestartNotice";
import { queueChange } from "./queue";

type Props = {
  modelName: string;
  /** 設定檔裡自己填的。null＝沒填，用閘道內建的價目。 */
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  /** 閘道實際會用的。null＝問不到閘道。 */
  effInputPerMTok: number | null;
  effOutputPerMTok: number | null;
  pricing: string;
};

/** 改一個模型的單價。單位是「每百萬 token 多少美元」，換算成每 token 在主機端做。 */
export default function PriceModelClient(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} aria-label={`改「${props.modelName}」的單價`}>
        改單價
      </Button>
      {open ? <PriceDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function PriceDialog({ onClose, ...p }: Props & { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  // 帶入現在實際用的價，不是空白：要微調的人有起點。
  const start = (own: number | null, eff: number | null) => (own != null ? tidyPrice(own) : eff ? tidyPrice(eff) : "");
  const [initial] = useState({
    input: start(p.inputPerMTok, p.effInputPerMTok),
    output: start(p.outputPerMTok, p.effOutputPerMTok),
  });
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const view = priceView(p);
  const custom = p.inputPerMTok != null;

  async function send(price: { input: number; output: number } | null) {
    await queueChange({
      op: "price",
      modelName: p.modelName,
      inputPerMTok: price?.input ?? null,
      outputPerMTok: price?.output ?? null,
    });
    toast.success(`「${p.modelName}」的單價已排隊等候套用。結果看「套用紀錄」。`);
    router.refresh();
  }

  async function clear() {
    const done = await confirm({
      title: `清除「${p.modelName}」自己填的單價？`,
      body: (
        <>
          <p>清除之後，改用閘道內建的價目計算花費。內建價目沒有這個模型時，花費會記成 0。</p>
          <RestartNotice />
        </>
      ),
      confirmLabel: "清除單價",
      danger: true,
      action: () => send(null),
    });
    if (done) onClose();
  }

  return (
    <Dialog
      title={`「${p.modelName}」的單價`}
      onClose={onClose}
      dirty={hasChanges(initial, value)}
      error={error}
      onSubmit={async () => {
        const pair = parsePricePair(value.input, value.output);
        if ("error" in pair) {
          setError(`${pair.error}。`);
          return false;
        }
        setError(null);
        await send(pair);
      }}
      footer={
        <>
          {custom ? <Button onClick={() => void clear()}>清除自己填的單價</Button> : null}
          <DialogClose />
          <DialogSubmit>儲存單價</DialogSubmit>
        </>
      }
    >
      {view.kind === "unknown" ? (
        <Notice tone="warn">現在問不到閘道，看不出目前的單價。下面填的值會直接存成新的單價。</Notice>
      ) : view.kind === "subscription" ? (
        <p>這個模型走訂閱，不照 token 計費，單價是 0 才正常。除非要估算改走付費要多少錢，不然不用填。</p>
      ) : view.kind === "zero" ? (
        <Notice tone="error" title="閘道不知道這個模型的單價">
          它的花費現在會記成 0，數字不是真的。請照供應商的價目表填上單價。
        </Notice>
      ) : (
        <p>
          現在用的是每百萬 token 輸入 US${view.input}、輸出 US${view.output}
          {view.custom ? "（自己填的）。" : "（閘道內建的價目）。內建的價目正確就不用填。"}
        </p>
      )}
      <FieldGrid>
        <Field label="輸入，每百萬 token" prefix="US$" required>
          <input
            value={value.input}
            onChange={(e) => setValue((v) => ({ ...v, input: e.target.value }))}
            placeholder="例：0.75"
            inputMode="decimal"
            autoComplete="off"
          />
        </Field>
        <Field label="輸出，每百萬 token" prefix="US$" required>
          <input
            value={value.output}
            onChange={(e) => setValue((v) => ({ ...v, output: e.target.value }))}
            placeholder="例：3.75"
            inputMode="decimal"
            autoComplete="off"
          />
        </Field>
      </FieldGrid>
      <p className="keys-hint">兩欄要一起填。存了之後就固定用這個價，供應商調價時要自己回來改。</p>
      <RestartNotice />
    </Dialog>
  );
}
