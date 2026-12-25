/**
 * 哪些 API 請求不靠登入就能進來。/api 底下的其他請求一律要登入（proxy.ts 把關）。
 * 純函式，不引用其他檔案，測試可直接 import。
 *
 * 要新增「給程式呼叫」的端點時：路由自己一定要驗固定 token，再加進這張清單。
 */

export type ApiRule = { readonly method: "GET" | "POST"; readonly path: string };

export const PUBLIC_API_RULES: readonly ApiRule[] = [
  // OTEL_INGEST_TOKEN
  { method: "POST", path: "/api/otel/v1/metrics" },
  { method: "POST", path: "/api/cli-usage" },
  // BOARD_PUSH_TOKEN（放在請求內容裡）
  { method: "POST", path: "/api/board/push" },
  // ALERT_CRON_TOKEN；board/sync 沒帶 token 時由路由改查登入
  { method: "POST", path: "/api/board/sync" },
  { method: "POST", path: "/api/budgets/check" },
  { method: "POST", path: "/api/alerts/bridge" },
  // HUB_API_TOKEN
  { method: "GET", path: "/api/hub/spend" },
  // 刻意公開：回模型名稱、供應商、後端型號，沒有金鑰與花費，供各專案的程式讀取
  { method: "GET", path: "/api/gemini-models" },
];

/**
 * 這兩支會收大量資料，proxy.ts 的 matcher 直接跳過它們：經過 proxy 的請求內容會先整包
 * 暫存在記憶體，超過 10MB 的部分會被丟掉。matcher 只能寫死字串，改這裡要一起改 proxy.ts
 * （測試會比對）。這兩支的路由檔只能有 POST——多寫一個方法就等於公開。
 */
export const PROXY_SKIPPED_API_PATHS: readonly string[] = ["/api/otel/v1/metrics", "/api/cli-usage"];

/** 登入系統自己的路徑（Auth.js 的固定動作名稱）。 */
const AUTH_PATH = /^\/api\/auth\/(providers|session|csrf|signin|signout|error|verify-request|(signin|callback)\/[a-z0-9-]+)$/;

/** 比對「原樣」的路徑：大小寫、結尾斜線、編碼、多餘斜線只要不同就不算。 */
export function isPublicApiRequest(method: string, pathname: string): boolean {
  const m = method === "HEAD" ? "GET" : method;
  if (AUTH_PATH.test(pathname)) return m === "GET" || m === "POST";
  return PUBLIC_API_RULES.some((r) => r.method === m && r.path === pathname);
}

/** 是不是打 API。這裡故意寬鬆（解碼、不分大小寫、合併斜線）：判成 API 只會回 401。 */
export function isApiPath(pathname: string): boolean {
  let p = pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // 解不開的編碼照原樣比
  }
  return /^\/+api(\/|$)/i.test(p);
}
