"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FxRate } from "@/lib/db";
import { Button, DataState, Disclosure, Field, FieldGrid, Notice, useToast } from "@/components/ui";
import { sendJson } from "@/lib/subs-send";
import { checkSetting } from "@/lib/subs-validate";
import { errorText, parseNumber } from "@/lib/ui-form";

const SOURCE_LABEL: Record<string, string> = {
  "open.er-api": "open.er-api（主來源）",
  "currency-api": "currency-api（備援）",
};

const KEYS = ["fx_usd_twd", "fx_markup_pct"] as const;
type Key = (typeof KEYS)[number];

/** 從別頁或同頁點 #fx 過來時自動展開並捲到位置。 */
function useOpenByHash(id: string) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let frame = 0;
    const go = () => {
      if (window.location.hash !== `#${id}`) return;
      setOpen(true);
      // 等展開後的高度排好再捲，頁尾附近的內容才捲得到。
      frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
    };
    frame = requestAnimationFrame(go);
    window.addEventListener("hashchange", go);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", go);
    };
  }, [id]);
  return [open, setOpen] as const;
}

/** 匯率與手續費。平常不用動，所以收合；目前的值寫在標題旁。fxInfo 是 null 代表讀不到。 */
export default function FxSettingsClient({
  initialFx,
  initialMarkup,
  fxInfo,
}: {
  initialFx: string;
  initialMarkup: string;
  fxInfo: FxRate | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useOpenByHash("fx");
  const saved: Record<Key, string> = { fx_usd_twd: initialFx, fx_markup_pct: initialMarkup };
  // 只記改過的欄位，沒動的一律顯示伺服器目前的值，也不會送出去蓋掉別的視窗剛存的。
  const [edits, setEdits] = useState<Partial<Record<Key, string>>>({});
  const [seen, setSeen] = useState(saved);
  const moved = KEYS.filter((k) => seen[k] !== saved[k]);
  if (moved.length > 0) {
    setSeen(saved);
    setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !moved.includes(k as Key))));
  }
  const values = { ...saved, ...edits };
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [failed, setFailed] = useState<string | null>(null);

  if (!fxInfo) {
    return (
      <Disclosure id="fx" title="匯率與手續費" hint="暫時讀不到目前的值" open={open} onOpenChange={setOpen}>
        <DataState kind="error" what="匯率設定" />
      </Disclosure>
    );
  }

  const change = (key: Key) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    setEdits((v) => ({ ...v, [key]: text }));
    setErrors((x) => ({ ...x, [key]: undefined }));
  };

  async function save() {
    setFailed(null);
    // 只送改過的；全部先驗過才送，避免一個存了、另一個被擋下。
    const checked = KEYS.filter((key) => parseNumber(values[key]) !== parseNumber(saved[key])).map((key) => ({
      key,
      result: checkSetting(key, parseNumber(values[key]) ?? ""),
    }));
    const bad: Partial<Record<Key, string>> = {};
    for (const { key, result } of checked) if (!result.ok) bad[key] = `${result.error}。`;
    setErrors(bad);
    if (Object.keys(bad).length > 0) return;
    if (checked.length === 0) {
      toast.info("沒有改任何欄位，維持原樣。");
      return;
    }
    try {
      for (const { key, result } of checked) {
        if (result.ok) await sendJson("/api/settings", "PATCH", { key, value: result.value });
      }
      toast.success("匯率與手續費已儲存。");
    } catch (err) {
      setFailed(errorText(err));
    }
    router.refresh();
  }

  const auto = fxInfo.source !== "manual";
  const state = !auto ? "，正在用備用匯率" : fxInfo.stale ? "，匯率超過兩天沒更新" : "";
  return (
    <Disclosure
      id="fx"
      open={open}
      onOpenChange={setOpen}
      title="匯率與手續費"
      hint={`目前 1 美元＝${fxInfo.rate.toFixed(2)} 台幣${auto ? `（含 ${fxInfo.markupPct}% 手續費）` : ""}${state}`}
    >
      {auto ? (
        <p>
          {fxInfo.day} 的匯率 {fxInfo.baseRate.toFixed(4)}，加上 {fxInfo.markupPct}% 手續費，等於{" "}
          <strong>{fxInfo.rate.toFixed(4)}</strong>。匯率每天自動更新，來源是 {SOURCE_LABEL[fxInfo.source] ?? fxInfo.source}。
        </p>
      ) : (
        <p>
          現在沒有自動抓到的匯率，所以用下面的備用匯率 <strong>{fxInfo.rate.toFixed(4)}</strong> 換算，不另外加手續費。
        </p>
      )}
      {auto && fxInfo.stale ? (
        <Notice tone="warn" title="匯率超過兩天沒更新">
          現在沿用 {fxInfo.day} 的匯率。到安裝這套軟體的主機，檢查抓匯率的定時工作有沒有在跑。是哪一支，看
          <Link href="/manual#jobs">說明頁的「主機上的定時工作」</Link>。
        </Notice>
      ) : null}
      <p className="subs-sub">改這裡只影響還沒發生的金額。已經扣款的，用的是扣款當天的匯率，不會跟著變。</p>
      <form
        className="subs-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <FieldGrid>
          <Field
            label="國外交易手續費"
            unit="%"
            required
            hint="信用卡刷外幣時銀行多收的比例，常見是 1.5。"
            error={errors.fx_markup_pct}
          >
            <input value={values.fx_markup_pct} onChange={change("fx_markup_pct")} inputMode="decimal" autoComplete="off" />
          </Field>
          <Field
            label="備用匯率（1 美元換多少台幣）"
            unit="台幣"
            required
            hint="完全抓不到匯率時才會用到。只是停止更新時，會沿用最後一次抓到的匯率。"
            error={errors.fx_usd_twd}
          >
            <input value={values.fx_usd_twd} onChange={change("fx_usd_twd")} inputMode="decimal" autoComplete="off" />
          </Field>
        </FieldGrid>
        {failed ? <Notice tone="error">{failed}</Notice> : null}
        <div>
          <Button type="submit" onClick={save}>
            儲存匯率設定
          </Button>
        </div>
      </form>
    </Disclosure>
  );
}
