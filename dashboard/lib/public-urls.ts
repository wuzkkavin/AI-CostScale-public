/**
 * 這套軟體「對外的網址」與「裝在哪個資料夾」，全部從環境變數讀，不寫死在程式裡。
 *
 * 為什麼要有這個檔（2026-12-22）：畫面上的接入範例、遙測接線指令、告警信裡的連結，原本都寫死
 * 作者自己的網域。這套軟體要送給別人用，別人照著畫面上的指令貼，資料會送到作者的主機。
 *
 * 規則只有一條：**沒設定就回 null，由呼叫的地方顯示「還沒設定」**。不准有預設網域——
 * 任何預設值都會是某個人的網址。
 *
 * 只能在伺服器端用（讀 process.env）。用戶端元件要用，由伺服器元件讀好之後當 props 傳下去。
 */

function clean(value: string | undefined): string | null {
  const v = (value ?? "").trim().replace(/\/+$/, "");
  return v ? v : null;
}

/**
 * 儀表板對外網址，例：https://cost.example.com（結尾不帶斜線）。
 * 先讀 PUBLIC_DASHBOARD_URL；沒有再讀 AUTH_URL（登入套件本來就需要它，裝過的人已經設了）。
 */
export function dashboardUrl(): string | null {
  return clean(process.env.PUBLIC_DASHBOARD_URL) ?? clean(process.env.AUTH_URL);
}

/**
 * 閘道對外網址，例：https://llm.example.com（結尾不帶斜線、不帶 /v1）。
 * 各專案填的 base URL 由它組出來。注意這不是 LITELLM_BASE_URL——那個是容器之間互連用的內部位址。
 * 舊版安裝時寫進 .env 的名字是 GATEWAY_PUBLIC_URL，沒改名也照樣讀得到。
 */
export function gatewayUrl(): string | null {
  return clean(process.env.PUBLIC_GATEWAY_URL) ?? clean(process.env.GATEWAY_PUBLIC_URL);
}

/**
 * 安裝資料夾在主機上的路徑，例：/opt/costscale。畫面上的修正步驟要叫人「打開哪個檔」時用。
 * 沒設定時回 null，呼叫端改用「你安裝這套軟體的資料夾」這種通用說法。
 */
export function installDir(): string | null {
  return clean(process.env.COSTSCALE_INSTALL_DIR);
}

/**
 * 頁尾版本號後面的署名：FOOTER_TEXT 是文字，FOOTER_URL 是點下去的網址，兩個都可以不填。
 * 都沒填回 null，頁尾顯示預設的署名（components/AppShell.tsx）。網址只收 http(s)，其他寫法一律當成沒填。
 */
export function footerCredit(
  env: Record<string, string | undefined> = process.env
): { text: string; url: string | null } | null {
  const url = httpUrl(env.FOOTER_URL);
  const text = (env.FOOTER_TEXT ?? "").trim();
  if (text) return { text, url };
  return url ? { text: new URL(url).host, url } : null;
}

function httpUrl(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!/^https?:\/\//i.test(v)) return null;
  try {
    return new URL(v).href;
  } catch {
    return null;
  }
}
