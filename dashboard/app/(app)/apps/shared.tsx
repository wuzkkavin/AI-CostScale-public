"use client";

import { useState } from "react";
import { Button } from "@/components/ui";
import { formatTwd, formatUsd } from "@/lib/format";
import { friendlyError, type AppLimitView, type AppModelView, type AppSubView, type KeyGap } from "@/lib/apps-view";

/** 清單上一個軟體的全部資料。null 一律代表「讀不到」，不是「沒有」。 */
export type AppView = {
  id: number;
  name: string;
  description: string | null;
  hasKey: boolean;
  keyTail: string;
  createdAt: string;
  /** 所選期間花費（美元），含重新簽發前的舊金鑰。 */
  spend: number | null;
  limit: AppLimitView | null;
  models: AppModelView | null;
  sub: AppSubView | null;
  /** 閘道上的金鑰跟這裡的設定對不上的地方；沒有金鑰的軟體是空陣列。 */
  gaps: KeyGap[] | null;
};

/** 換算台幣用的匯率與說明。rate 是 null＝匯率讀不到，這時一律不顯示台幣。 */
export type Fx = { rate: number | null; note: string };

/** 閘道上可選的模型（不含訂閱）與每個名稱的一行說明。 */
export type Gateway = {
  models: string[];
  notes: Record<string, string>;
  url: string | null;
  /** 讀不到閘道時的提示；null＝讀得到。 */
  down: { title: string; text: string } | null;
};

/** 同一個金額永遠「美元＋台幣」並列，避免誤會幣別；匯率讀不到時只寫美元。 */
export const moneyText = (usd: number, rate: number | null) =>
  `US$${formatUsd(usd)}${rate == null ? "" : `（約 NT$${formatTwd(usd * rate)}）`}`;

/** 失敗時丟出白話的 Error；伺服器回的完整內容放在 data，原始訊息在主控台。 */
export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown>) {
    super(message, { cause: data.error });
    this.status = status;
    this.data = data;
  }
}

export async function callApi<T>(url: string, method: string, body?: object): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === "string" ? friendlyError(data.error) : `伺服器沒有完成這次操作（${res.status}）。請稍後再試一次。`,
      res.status,
      data
    );
  }
  return data as T;
}

/**
 * 複製鈕。一定要回報成敗：瀏覽器在非 https 的網址會拒絕複製，
 * 默默失敗的話，使用者會關掉只顯示一次的金鑰，然後才發現手上什麼都沒有。
 */
export function CopyButton({
  text,
  label,
  variant,
  autoFocus = false,
  onCopied,
}: {
  text: string;
  label: string;
  variant?: "primary";
  /** 對話框開啟時焦點放在這顆。 */
  autoFocus?: boolean;
  onCopied?: () => void;
}) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  return (
    <span className="apps-copy">
      <Button
        variant={variant}
        data-autofocus={autoFocus || undefined}
        onClick={() => {
          Promise.resolve()
            .then(() => navigator.clipboard.writeText(text))
            .then(
              () => {
                setState("ok");
                onCopied?.();
                setTimeout(() => setState("idle"), 2500);
              },
              () => setState("fail")
            );
        }}
      >
        {state === "ok" ? "已複製" : label}
      </Button>
      <span role="status" className="apps-copy-fail">
        {state === "fail" ? "瀏覽器不讓網頁複製。請用滑鼠選取上面的文字，按 Ctrl+C。" : ""}
      </span>
    </span>
  );
}
