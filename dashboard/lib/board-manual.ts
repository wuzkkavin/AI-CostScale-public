/** 說明頁：帶入這套安裝的對外網址。 */

/**
 * 這兩個值會進到 markdown 再變成 HTML，所以用「只准出現哪些字元」的白名單，其餘當成沒設定。
 * 只擋引號與角括號不夠：markdown 的括號能把網址截斷、後面再接一個 javascript: 連結。
 * 准許的形式：http(s)://主機名稱[:埠][/路徑]，路徑只能有英數字與 . _ ~ / -。
 * 帶查詢字串（?）或 IPv6 位址的寫法不收，對外網址用不到。
 */
function safeUrl(url: string | null): string | null {
  return url && /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~/-]*)?$/i.test(url) ? url : null;
}

export function fillUrls(md: string, gateway: string | null, dashboard: string | null): string {
  return md
    .replaceAll("{{GATEWAY_URL}}", () => safeUrl(gateway) ?? "（尚未設定，請在 .env 填 PUBLIC_GATEWAY_URL）")
    .replaceAll("{{DASHBOARD_URL}}", () => safeUrl(dashboard) ?? "（尚未設定，請在 .env 填 PUBLIC_DASHBOARD_URL）");
}
