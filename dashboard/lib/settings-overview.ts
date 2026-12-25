/**
 * 設定總覽：把散在各處的設定整理成一張清單（純函式，不查資料庫、不讀環境變數）。
 * 密鑰、內部位址、資料夾路徑一律只回有沒有設定，信箱先遮好，原值不會進到輸出裡。
 */
import { maskEmail } from "./mask-email";
import { isLocalMode } from "./mode";
import { dbPasswordProblem, MIN_AUTH_SECRET_LENGTH, secretProblem, type SecretProblem } from "./secret-check";

export type SettingItem = {
  name: string;
  value: string;
  /** 有好幾個值時逐一列出，畫面用它取代 value。 */
  list?: string[];
  /** set 有值、unset 還沒設定、failed 讀不到、alert 要處理。 */
  state: "set" | "unset" | "failed" | "alert";
  desc: string;
  /** 畫面上可以改的：連到哪裡。 */
  link?: { href: string; label: string };
  /** 安裝時設定的：.env 裡的哪幾行。 */
  env?: string[];
};
export type SettingGroup = { id: string; title: string; items: SettingItem[] };

/** 資料庫讀出來的現況。讀不到的欄位傳 null，畫面顯示「讀取失敗」。 */
export type SettingsFacts = {
  settings: Record<string, string> | null;
  fx: { rate: number; auto: boolean; day: string | null } | null;
  budgets: { total: number; enabled: number } | null;
  hardLimits: { apps: number; limited: number } | null;
  creditWarnings: { label: string; warnBelowTwd: number; enabled: boolean }[] | null;
  freeQuotas: { total: number; limited: number } | null;
  modelExpiryDays: number;
  recipients: string[];
  mailReady: boolean;
  dashboardUrl: string | null;
  gatewayUrl: string | null;
  installDir: string | null;
  /** 管理員帳號密碼登入有沒有啟用（帳號與雜湊都有效）。 */
  passwordLogin: boolean;
  /** Google 登入有沒有啟用（兩個值都填好）。 */
  googleLogin: boolean;
  footer: { text: string; url: string | null } | null;
  spikeDefaults: { multiplier: number; minUsd: number };
};

type Env = Record<string, string | undefined>;
type Value = Pick<SettingItem, "value" | "state">;

const FAILED: Value = { value: "讀取失敗", state: "failed" };
const UNSET: Value = { value: "還沒設定", state: "unset" };
const filled = (v: string | undefined) => (v ?? "").trim() !== "";
const plain = (v: string | null | undefined): Value => (v && v.trim() ? { value: v.trim(), state: "set" } : UNSET);
const EDIT = "前往修改";

function secret(problem: SecretProblem | null): Value {
  if (problem === "empty") return UNSET;
  if (problem === "template") return { value: "還是範本值，要換掉", state: "alert" };
  if (problem === "short") return { value: "太短，要換掉", state: "alert" };
  return { value: "已設定", state: "set" };
}
const token = (v: string | undefined) => secret(secretProblem(v));

function listCount(raw: string | undefined): number {
  if (!raw) return 0;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.length : 0;
  } catch {
    return 0;
  }
}
const count = (n: number, unit: string): Value => (n > 0 ? { value: `${n} ${unit}`, state: "set" } : UNSET);
const emails = (list: string[]): Value & Pick<SettingItem, "list"> =>
  list.length > 0 ? { ...count(list.length, "個信箱"), list: list.map(maskEmail) } : UNSET;
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function buildSettingsOverview(facts: SettingsFacts, env: Env): SettingGroup[] {
  const s = facts.settings;
  const fromDb = (key: string, format: (v: string) => string, fallback?: string): Value => {
    if (!s) return FAILED;
    const v = s[key] ?? fallback;
    return v === undefined || v === "" ? UNSET : { value: format(v), state: "set" };
  };
  const board = (key: string, unit: string): Value => (s ? count(listCount(s[key]), unit) : FAILED);

  return [
    {
      id: "money",
      title: "金額與匯率",
      items: [
        {
          name: "目前的換算匯率",
          ...(facts.fx
            ? {
                value: `1 美元 = NT$${facts.fx.rate.toFixed(2)}（${facts.fx.auto ? `${facts.fx.day} 自動更新，已含手續費` : "用備用匯率"}）`,
                state: "set" as const,
              }
            : FAILED),
          desc: "每天自動抓，不用手動改。",
          link: { href: "/subscriptions#fx", label: "看匯率" },
        },
        {
          name: "備用匯率",
          ...fromDb("fx_usd_twd", (v) => `1 美元 = NT$${v}`),
          desc: "抓不到任何匯率時才會用。",
          link: { href: "/subscriptions#fx", label: EDIT },
        },
        {
          name: "國外交易手續費",
          ...fromDb("fx_markup_pct", (v) => `${v}%`),
          desc: "刷卡付美元時銀行加收的比例，會算進台幣金額。",
          link: { href: "/subscriptions#fx", label: EDIT },
        },
        {
          name: "免費額度的每日上限",
          ...(facts.freeQuotas
            ? facts.freeQuotas.total > 0
              ? { value: `${facts.freeQuotas.total} 個免費模型，${facts.freeQuotas.limited} 個有填上限`, state: "set" as const }
              : UNSET
            : FAILED),
          desc: "填了才看得到今天還剩多少免費額度。",
          link: { href: "/keys#free-quota", label: EDIT },
        },
      ],
    },
    {
      id: "alerts",
      title: "提醒與預算",
      items: [
        {
          name: "預算提醒",
          ...(facts.budgets
            ? facts.budgets.total > 0
              ? { value: `${facts.budgets.total} 筆，${facts.budgets.enabled} 筆啟用中`, state: "set" as const }
              : UNSET
            : FAILED),
          desc: "快超過時通知你，不會擋住軟體。",
          link: { href: "/budgets", label: EDIT },
        },
        {
          name: "每月硬上限",
          ...(facts.hardLimits
            ? facts.hardLimits.limited > 0
              ? { value: `${facts.hardLimits.apps} 個軟體，${facts.hardLimits.limited} 個有設上限`, state: "set" as const }
              : UNSET
            : FAILED),
          desc: "花到上限就擋住那個軟體，下個月自動恢復。",
          link: { href: "/apps", label: EDIT },
        },
        {
          name: "單日暴增的倍數",
          ...fromDb("spike_multiplier", (v) => `平常的 ${v} 倍`, String(facts.spikeDefaults.multiplier)),
          desc: "今天花費達到前 7 天平均的幾倍，就提醒你。",
          link: { href: "/budgets#spike", label: EDIT },
        },
        {
          name: "單日暴增的最低金額",
          ...fromDb("spike_min_usd", (v) => `US$${money(Number(v))}`, String(facts.spikeDefaults.minUsd)),
          desc: "今天花不到這個金額，就不提醒。",
          link: { href: "/budgets#spike", label: EDIT },
        },
        {
          name: "贈金警示線",
          ...(facts.creditWarnings
            ? facts.creditWarnings.length > 0
              ? {
                  value: facts.creditWarnings
                    .map((c) => `${c.label} NT$${Math.round(c.warnBelowTwd).toLocaleString("en-US")}${c.enabled ? "" : "（停用）"}`)
                    .join("、"),
                  state: "set" as const,
                }
              : UNSET
            : FAILED),
          desc: "GCP 贈金剩不到這個金額，就提醒你換帳號。",
          link: { href: "/usage/billing#credits", label: EDIT },
        },
        {
          name: "模型停用的提醒天數",
          value: `提前 ${facts.modelExpiryDays} 天${filled(env.MODEL_EXPIRY_WARN_DAYS) ? "" : "（預設）"}`,
          state: "set",
          desc: "正在用的模型快停用時，提前幾天出現在待處理事項。",
          env: ["MODEL_EXPIRY_WARN_DAYS"],
        },
        {
          name: "寄信功能",
          ...(facts.mailReady ? { value: "已設定", state: "set" as const } : UNSET),
          desc: "設定之後，提醒除了顯示在畫面上，還會寄信。",
          env: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"],
        },
        {
          name: "提醒信的收件人",
          ...emails(facts.recipients),
          desc: "可以填好幾個信箱，用逗號隔開。",
          env: ["ALERT_EMAIL_TO"],
        },
        {
          name: "定時檢查的通行碼",
          ...token(env.ALERT_CRON_TOKEN),
          desc: "主機上的排程用它來定時檢查預算。沒設定就不會自動寄信。",
          env: ["ALERT_CRON_TOKEN"],
        },
      ],
    },
    {
      id: "gateway",
      title: "閘道與網址",
      items: [
        {
          name: "儀表板網址",
          ...plain(facts.dashboardUrl),
          desc: "提醒信裡的連結、用量回報指令會用到。",
          env: ["PUBLIC_DASHBOARD_URL"],
        },
        {
          name: "閘道網址",
          ...plain(facts.gatewayUrl),
          desc: "你的軟體要連的網址，畫面上的接入範例會用到。",
          env: ["PUBLIC_GATEWAY_URL"],
        },
        {
          name: "閘道主金鑰",
          ...token(env.LITELLM_MASTER_KEY),
          desc: "儀表板用它替軟體發金鑰。不要給別人。",
          env: ["LITELLM_MASTER_KEY"],
        },
        {
          name: "資料庫密碼",
          ...secret(filled(env.DATABASE_URL) ? dbPasswordProblem(env.DATABASE_URL) : "empty"),
          desc: "要先在資料庫裡改密碼，再改這一行，順序反了會連不上。",
          env: ["DB_PASSWORD"],
        },
        {
          name: "安裝資料夾",
          ...(facts.installDir ? { value: "已設定", state: "set" as const } : UNSET),
          desc: "填了之後，修正步驟會直接寫出完整路徑。",
          env: ["COSTSCALE_INSTALL_DIR"],
        },
        {
          name: "訂閱橋接",
          ...(env.BRIDGE_CONFIGURED === "1" ? { value: "已啟用", state: "set" as const } : { value: "沒有啟用", state: "unset" as const }),
          desc: "選用功能：讓軟體改用你的訂閱額度。裝好之後把第一行改成 1。",
          env: ["BRIDGE_CONFIGURED", "BRIDGE_TOKEN"],
        },
        {
          name: "GCP 專案代號",
          ...plain(env.GCP_PROJECT),
          desc: "選用：有接 GCP 用量抓取才需要，用來避免重複計算。",
          env: ["GCP_PROJECT"],
        },
        {
          name: "Vertex AI 的 GCP 專案",
          ...plain(env.VERTEX_PROJECT),
          desc: "選用：閘道用 Vertex AI 才需要。改了之後，閘道也要一起重建。",
          env: ["VERTEX_PROJECT"],
        },
        {
          name: "閘道改用別的 GCP 專案的日期",
          ...plain(env.VERTEX_GATEWAY_MOVED_DAY),
          desc: "選用：多數人不用填。",
          env: ["VERTEX_GATEWAY_MOVED_DAY"],
        },
        {
          name: "用量回報的通行碼",
          ...token(env.OTEL_INGEST_TOKEN),
          desc: "選用：電腦上的 Claude Code、Codex 回報用量時要帶。",
          env: ["OTEL_INGEST_TOKEN"],
        },
        {
          name: "花費查詢的通行碼",
          ...token(env.HUB_API_TOKEN),
          desc: "選用：讓別的系統來讀各軟體的每月花費。",
          env: ["HUB_API_TOKEN"],
        },
      ],
    },
    {
      id: "login",
      title: "登入",
      items: [
        {
          name: "登入檢查",
          ...(env.AUTH_DISABLED === "1"
            ? { value: "關閉中，任何人都進得來", state: "alert" as const }
            : { value: "開啟", state: "set" as const }),
          desc: "正式使用一定要開啟，把這一行改成 0。",
          env: ["AUTH_DISABLED"],
        },
        {
          name: "管理員帳號密碼登入",
          ...(facts.passwordLogin
            ? { value: "已設定", state: "set" as const }
            : filled(env.AUTH_ADMIN_USER) || filled(env.AUTH_ADMIN_PASSWORD_HASH)
              ? { value: "沒有填完整或格式不對，不能用", state: "alert" as const }
              : UNSET),
          desc: isLocalMode(env)
            ? "用設定工具的「更改管理員帳號或密碼」來改，不要手改這兩行。"
            : "用 scripts/set-admin-password.sh 來改，不要手改這兩行。",
          env: ["AUTH_ADMIN_USER", "AUTH_ADMIN_PASSWORD_HASH"],
        },
        {
          name: "可以登入的信箱",
          ...emails((env.AUTH_ALLOWED_EMAILS ?? "").split(",").filter((x) => x.trim())),
          desc: "選用：只有名單上的 Google 帳號進得來，用逗號隔開。帳號密碼登入不看這份名單。",
          env: ["AUTH_ALLOWED_EMAILS"],
        },
        {
          name: "Google 登入",
          ...(facts.googleLogin ? { value: "已設定", state: "set" as const } : UNSET),
          desc: "選用：在 Google 申請的登入憑證，兩個都要填。",
          env: ["AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"],
        },
        {
          name: "登入用的亂數密鑰",
          ...secret(secretProblem(env.AUTH_SECRET, MIN_AUTH_SECRET_LENGTH)),
          desc: "保護登入狀態用。換掉之後，所有人要重新登入。",
          env: ["AUTH_SECRET"],
        },
      ],
    },
    {
      id: "board",
      title: "看板",
      items: [
        {
          name: "追蹤的 GitHub 專案",
          ...board("board_tracked", "個"),
          desc: "這些專案的進度會自動出現在看板。按看板右上的「看板設定」。",
          link: { href: "/projects", label: EDIT },
        },
        {
          name: "軟體分類清單",
          ...board("board_categories", "項"),
          desc: "編輯卡片時可以選的分類。按看板右上的「看板設定」。",
          link: { href: "/projects", label: EDIT },
        },
        {
          name: "開啟工具清單",
          ...board("board_apps", "項"),
          desc: "編輯卡片時可以選的工具。按看板右上的「看板設定」。",
          link: { href: "/projects", label: EDIT },
        },
        {
          name: "GitHub 通行碼",
          ...(filled(env.GITHUB_TOKENS) || filled(env.GITHUB_TOKEN) ? { value: "已設定", state: "set" as const } : UNSET),
          desc: "選用：看板要讀寫 GitHub 專案才需要。有好幾個帳號時填第二行。",
          env: ["GITHUB_TOKEN", "GITHUB_TOKENS"],
        },
        {
          name: "看板推送的通行碼",
          ...token(env.BOARD_PUSH_TOKEN),
          desc: "選用：讓電腦把專案進度推送到看板。",
          env: ["BOARD_PUSH_TOKEN"],
        },
      ],
    },
    {
      id: "footer",
      title: "頁尾",
      items: [
        {
          name: "頁尾文字",
          ...plain(env.FOOTER_TEXT),
          desc: "顯示在版本號後面，例如你的公司名稱。沒填就顯示軟體名稱。",
          env: ["FOOTER_TEXT"],
        },
        {
          name: "頁尾連結",
          ...(filled(env.FOOTER_URL) && !facts.footer?.url
            ? { value: "網址格式不對，沒有套用", state: "alert" as const }
            : plain(facts.footer?.url)),
          desc: "點頁尾文字會打開的網址，要用 http:// 或 https:// 開頭。",
          env: ["FOOTER_URL"],
        },
      ],
    },
    {
      id: "internal",
      title: "內部連線（安裝檔已經設好，不用改）",
      items: [
        { name: "閘道的內部位址", ...hidden(env.LITELLM_BASE_URL), desc: "儀表板連到閘道用。", env: ["LITELLM_BASE_URL"] },
        { name: "閘道設定檔的位置", ...hidden(env.LITELLM_CONFIG_PATH), desc: "儀表板從這裡讀模型清單。", env: ["LITELLM_CONFIG_PATH"] },
        { name: "供應商金鑰的暫存資料夾", ...hidden(env.UPSTREAM_KEY_SPOOL), desc: "新增供應商金鑰時暫放，套用後就刪除。", env: ["UPSTREAM_KEY_SPOOL"] },
        { name: "訂閱橋接的檢查網址", ...hidden(env.BRIDGE_HEALTH_URL), desc: "用來確認訂閱橋接通不通。", env: ["BRIDGE_HEALTH_URL"] },
        {
          name: "安裝方式",
          value: isLocalMode(env) ? "裝在自己電腦上" : "裝在雲端主機",
          state: "set",
          desc: "由安裝程式設定，畫面上的操作步驟跟著它變。",
          env: ["COSTSCALE_MODE"],
        },
        { name: "登入回呼網址", ...plain(env.AUTH_URL), desc: "登入完成後回到哪個網址。沒填儀表板網址時，也用這個。", env: ["AUTH_URL"] },
        { name: "是否信任前面的代理伺服器", ...inner(env.TRUST_PROXY), desc: "1 代表用 nginx 傳來的位址判斷是誰在登入。裝在雲端主機才會是 1。", env: ["TRUST_PROXY"] },
        { name: "資料庫連線數上限", ...inner(env.DB_POOL_MAX), desc: "很多人同時開、常出現讀取失敗時才調大，不要超過 30。沒填是 10。", env: ["DB_POOL_MAX"] },
        { name: "資料庫排隊時間上限", ...inner(env.DB_POOL_TIMEOUT_MS), desc: "最多等幾毫秒，超過就顯示讀取失敗。沒填是 10000（10 秒）。", env: ["DB_POOL_TIMEOUT_MS"] },
      ],
    },
  ];
}

/** 位址與路徑：只說有沒有設定。 */
const hidden = (v: string | undefined): Value => ({ value: filled(v) ? "已設定" : "用預設值", state: "set" });
const inner = (v: string | undefined): Value => (filled(v) ? plain(v) : { value: "用預設值", state: "set" });
