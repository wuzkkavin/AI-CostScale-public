/** 「用量明細」三個頁籤的純函式：分段切換、網址、分頁、清單收合。不匯入任何東西，方便直接測。 */

export type UsageView = "usage" | "status" | "saving";

export type RangeParams = { range?: string; from?: string; to?: string };

/** 網址的 ?view=；沒寫或寫錯一律當成「用量」。 */
export function parseUsageView(raw: unknown): UsageView {
  return raw === "status" || raw === "saving" ? raw : "usage";
}

/** 舊頁面用過的錨點現在在哪一段。沒列到的回 null，代表不用換段。 */
const ANCHOR_VIEW: Record<string, UsageView> = {
  "model-swap": "saving",
  "thinking-share": "saving",
  setup: "usage",
};

export function viewOfAnchor(hash: string): UsageView | null {
  const id = hash.replace(/^#/, "");
  return Object.hasOwn(ANCHOR_VIEW, id) ? ANCHOR_VIEW[id] : null;
}

/** 切換分段時保留日期區間；預設的「用量」不寫進網址。 */
export function usageViewHref(view: UsageView, params: RangeParams): string {
  const q = new URLSearchParams();
  if (view !== "usage") q.set("view", view);
  for (const key of ["range", "from", "to"] as const) {
    if (params[key]) q.set(key, params[key]);
  }
  const s = q.toString();
  return `/usage${s ? `?${s}` : ""}`;
}

export type RequestQuery = { app: string; tag: string; status: string; sort: string; page: number };

/**
 * 請求紀錄的網址：保留日期區間，再疊上篩選、排序與頁碼，預設值不寫進網址。
 * 一律跳到逐筆紀錄，不然按了看起來沒反應。
 */
export function requestsHref(range: RangeParams, query: Partial<RequestQuery>): string {
  const q = new URLSearchParams();
  for (const key of ["range", "from", "to"] as const) {
    if (range[key]) q.set(key, range[key]);
  }
  if (query.app && query.app !== "all") q.set("app", query.app);
  if (query.tag) q.set("tag", query.tag);
  if (query.status && query.status !== "all") q.set("status", query.status);
  if (query.sort && query.sort !== "time") q.set("sort", query.sort);
  if (query.page && query.page > 1) q.set("page", String(query.page));
  const s = q.toString();
  return `/usage/requests${s ? `?${s}` : ""}#request-log`;
}

/** 目前套用的條件，寫成一句話，例如「結果：失敗，花費高的在前」。都是預設值時是空字串。 */
export function filterSummary(query: Pick<RequestQuery, "app" | "tag" | "status" | "sort">, appLabel?: string): string {
  const parts: string[] = [];
  if (query.app === "none") parts.push("軟體：未歸戶");
  else if (query.app !== "all") parts.push(`軟體：${appLabel ?? query.app}`);
  if (query.tag) parts.push(`標籤：${query.tag}`);
  if (query.status !== "all") parts.push(`結果：${query.status === "failure" ? "失敗" : "成功"}`);
  if (query.sort === "spend") parts.push("花費高的在前");
  return parts.join("，");
}

/** 美元。不到一分錢的留四位，才不會看起來是 0。 */
export function usdText(n: number): string {
  const digits = n > 0 && n < 0.01 ? 4 : 2;
  return `US$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** 台幣取整數；不到一元的留兩位。 */
export function twdText(n: number): string {
  const digits = n > 0 && n < 1 ? 2 : 0;
  return `NT$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export type PageWindow = {
  /** 畫面上的頁碼 */
  page: number;
  /** 查詢函式要的頁碼 */
  serverPage: number;
  /** 這一頁在查詢結果裡從第幾筆開始 */
  offset: number;
};

/**
 * 畫面每頁 uiSize 筆，查詢每次固定取 serverSize 筆（uiSize 必須能整除 serverSize）。
 * 頁碼不合法時回第 1 頁；超過查詢上限時停在最後一頁。
 */
export function pageWindow(raw: unknown, uiSize: number, serverSize: number, maxServerPage: number): PageWindow {
  const perServer = serverSize / uiSize;
  const n = typeof raw === "string" && /^\d{1,7}$/.test(raw) ? Number(raw) : 1;
  const page = Math.min(Math.max(n, 1), maxServerPage * perServer);
  return {
    page,
    serverPage: Math.floor((page - 1) / perServer) + 1,
    offset: ((page - 1) % perServer) * uiSize,
  };
}

/** 前 n 項直接顯示，其餘收進「展開」。只多出一項時不收，收了反而多點一下。 */
export function splitTop<T>(rows: readonly T[], n: number): { top: T[]; rest: T[] } {
  if (rows.length <= n + 1) return { top: [...rows], rest: [] };
  return { top: rows.slice(0, n), rest: rows.slice(n) };
}

/** 兩端顯示出來一樣時只寫一個，不寫「US$0.01～US$0.01」。 */
export function rangeText(low: string, high: string): string {
  return low === high ? low : `${low}～${high}`;
}

/** 依供應商分組，組內順序照傳進來的順序，項目多的組排前面。 */
export function groupByProvider<T extends { providers: string[] }>(rows: readonly T[]): { provider: string; items: T[] }[] {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const key = r.providers.join("、") || "其他";
    const list = map.get(key);
    if (list) list.push(r);
    else map.set(key, [r]);
  }
  return [...map.entries()]
    .map(([provider, items]) => ({ provider, items }))
    .sort((a, b) => Number(a.provider === "其他") - Number(b.provider === "其他") || b.items.length - a.items.length || a.provider.localeCompare(b.provider));
}
