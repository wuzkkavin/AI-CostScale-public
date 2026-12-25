/** 請求失敗的原因：翻成人話，以及把原始錯誤訊息遮好。大屏與請求紀錄共用。不匯入任何東西，方便直接測。 */

export type FailureReason = {
  level: "warn" | "crit";
  text: string;
  /** false 代表沒有對應的白話說明，text 是遮過的原始訊息片段 */
  known: boolean;
};

const KEY = "〔金鑰〕";
const ADDR = "〔位址〕";

/** 由上往下依序套用。寧可多遮：看不懂少幾個字沒關係，金鑰外流收不回來。 */
const MASKS: [RegExp, string][] = [
  // 錯誤訊息有時會把送出的內容整段附上，這個網站不顯示對話內容，從那裡開始全部不要
  [/["']?\b(messages|content|prompt|input|input_value|contents|parts)\b["']?\s*[:=]\s*["'[{][\s\S]*$/i, "$1：〔內容略〕"],
  // 整個網址都遮：可能帶帳密、查詢參數裡的金鑰，或內部主機名稱
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>）)\]]+/gi, "〔網址〕"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g, "〔信箱〕"],
  [/\b(Bearer|Basic)\s+[^\s"',;]+/gi, `$1 ${KEY}`],
  [/((?:passed in|received)\s*[:=]\s*)["']?[^\s"',;]+/gi, `$1${KEY}`],
  [/(["']?(?:[\w-]*(?:api[_-]?key|access[_-]?token|secret|password|passwd|pwd|authorization))["']?\s*[:=]\s*)["']?(?!Bearer|Basic)[^\s"',;]+/gi, `$1${KEY}`],
  [/(?:sk-|AIza|AQ\.|gsk_|xai-|r8_|hf_|gh[pousr]_|github_pat_|ya29\.|AKIA|eyJ)[A-Za-z0-9_*.\-/+=]+/g, KEY],
  // 供應商自己打過星號的金鑰，前後幾碼一樣是金鑰的一部分
  [/[^\s"'=:,]*\*{3,}[^\s"',;]*/g, KEY],
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, KEY],
  [/\borg-[A-Za-z0-9]+/g, "〔組織〕"],
  [/\bprojects\/[^/\s"',]+/gi, "projects/〔專案〕"],
  [/\b(project\s+)["']?[\w-]*\d[\w-]*["']?/gi, "$1〔專案〕"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, ADDR],
  // IPv6：要有 :: 或五段以上，才不會把 12:30:05 這種時間當成位址
  [/(?<![\w:])\[?(?=[0-9a-f:]*::|(?:[0-9a-f]{1,4}:){5})[0-9a-f:]{3,}\]?(?::\d+)?/gi, ADDR],
  [/\b[A-Za-z0-9][A-Za-z0-9.-]*:\d{4,5}\b/g, ADDR],
  [/\b(?:localhost|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:internal|local|lan|localdomain))\b/gi, ADDR],
  [/((?:\bhost(?: name)?|ENOTFOUND|EAI_AGAIN)\s+)["']?(?!name\b)[\w.-]+["']?/gi, `$1${ADDR}`],
  // Python 的寫法把連接埠分開放：('位址', 8317)
  [/〔位址〕(["']?\s*,\s*)\d{2,5}\b/g, `${ADDR}$1〔埠〕`],
  [/(?:\b[A-Za-z]:\\|(?<![\w/])\/(?:app|usr|home|root|var|etc|opt|tmp|mnt|srv)\/)[^\s"'),]*/g, "〔路徑〕"],
];

/** 遮掉金鑰片段、位址、信箱、路徑與對話內容。一定要在截短之前做，切到一半的金鑰會認不出來。 */
export function maskSensitive(message: string | null | undefined): string {
  let out = (message ?? "").replace(/\s+/g, " ").trim();
  for (const [re, to] of MASKS) out = out.replace(re, to);
  return out;
}

const BY_CODE: Record<string, string> = {
  "400": "送出的內容不符合這個模型的規定（400）",
  "403": "這把金鑰沒有權限用這個模型（403）",
  "404": "找不到這個模型，名稱打錯或已經下架（404）",
  "408": "等太久沒有回應（408）",
  "413": "一次送出的內容太長（413）",
  "422": "送出的內容格式不對（422）",
};

/** 失敗原因翻成人話。認不得的退回遮過的原始訊息片段。 */
export function describeFailure(code: string | null, cls: string | null, msg: string | null): FailureReason {
  const m = msg ?? "";
  const known = (level: FailureReason["level"], text: string): FailureReason => ({ level, text, known: true });
  if (/budget has been exceeded/i.test(m) || /budget/i.test(cls ?? "")) return known("crit", "超過每月硬上限，閘道擋下（429）");
  if (/Claude 訂閱額度/.test(m)) return known("warn", "Claude 訂閱額度到頂或低於保留量，橋接擋下");
  if (/Malformed API Key/i.test(m)) return known("crit", "金鑰格式錯誤（少了 Bearer 前綴）");
  if (/Virtual Key expected/i.test(m)) return known("crit", "軟體還在用供應商金鑰，要換成軟體金鑰（401）");
  if (code === "429") return known("warn", /gemini/i.test(m) ? "Gemini 用量太快被擋（429）" : "供應商：用量太快被擋（429）");
  if (code === "401") return known("crit", "驗證失敗（401）");
  if (code && Number(code) >= 500) return known("warn", `供應商錯誤（${code}）`);
  if (code && BY_CODE[code]) return known("warn", BY_CODE[code]);
  return { level: "warn", text: maskSensitive(m).slice(0, 40) || "失敗（沒有錯誤訊息）", known: false };
}

export type RequestFailure = {
  /** 白話原因 */
  reason: string;
  /** 原始代碼，例如「429 · RateLimitError」；沒有記錄是空字串 */
  code: string;
  /** 遮過的原始訊息；沒有記錄是空字串 */
  message: string;
};

const MESSAGE_MAX = 240;

/** 請求紀錄「詳細」要顯示的三項。回傳值可以直接送到瀏覽器。 */
export function requestFailure(code: string | null, cls: string | null, msg: string | null): RequestFailure {
  const d = describeFailure(code, cls, msg);
  const masked = maskSensitive(msg);
  return {
    reason: d.known ? d.text : masked ? "其他原因，看下面的原始訊息" : "閘道沒有記下原因",
    code: [code, cls].map((x) => maskSensitive(x).slice(0, 60)).filter(Boolean).join(" · "),
    message: masked.length > MESSAGE_MAX ? `${masked.slice(0, MESSAGE_MAX)}…` : masked,
  };
}
