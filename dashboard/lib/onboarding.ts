/**
 * 上手清單的步驟與完成判斷（純函式，不碰資料庫與網路）。資料在 lib/onboarding-data.ts。
 *
 * 每個訊號用 Probe 包起來：查得到是 { ok: true, value }，丟例外或逾時是 { ok: false, error }。
 * 查不到的那一步一律顯示「無法確認」，不當成已完成，也不當成沒做：兩種都是在對使用者說謊。
 */

export type Probe<T> = { ok: true; value: T } | { ok: false; error: string };

export type OnboardingStepId = "key" | "app" | "call" | "schedule" | "subscription";

export type OnboardingSignals = {
  /** 真的填過的供應商金鑰把數，以及閘道上第一個真的能用的模型。 */
  providerKeys: Probe<{ realCount: number; totalCount: number; model: string | null }>;
  /** 發過金鑰的軟體數。 */
  appCount: Probe<number>;
  /** 用軟體金鑰（含換掉的舊金鑰）成功呼叫的筆數。 */
  successCalls: Probe<number>;
  /** 匯率最新一筆寫入距今幾小時。null＝表是空的。 */
  fxAgeHours: Probe<number | null>;
  /** 登記過的訂閱數。 */
  subscriptionCount: Probe<number>;
};

export type OnboardingStep = {
  id: OnboardingStepId;
  /** true＝已完成、false＝還沒做、null＝無法確認。 */
  done: boolean | null;
  optional: boolean;
  title: string;
  /** 為什麼要做，一句話。 */
  desc: string;
  /** 依現況變動：看到了什麼、下一步按哪裡。 */
  note: string;
  link: { href: string; label: string } | null;
  /** 要在電腦上打的指令。 */
  commands: { label: string | null; command: string }[];
};

export type Onboarding = {
  steps: OnboardingStep[];
  doneCount: number;
  /** 還沒確認完成的必做步驟數。 */
  remaining: number;
  /** 現在該做的那一步；沒有明確還沒做的步驟時是 null。 */
  current: OnboardingStepId | null;
};

/** 「先收起」記在 cookie 的名字。伺服器元件與用戶端元件共用。 */
export const ONBOARDING_COOKIE = "cs_onboarding_hidden";
export const FALLBACK_MODEL = "gemini-flash-free";
/** 匯率最新一筆的寫入時間在幾小時內，才算排程有在跑。排程每天都會抓，多留 2 小時給延遲。 */
export const FX_FRESH_HOURS = 26;
/** 範本裡未填金鑰的佔位字是 "placeholder"，尾 4 碼是 "lder"。 */
export const PLACEHOLDER_TAIL = "lder";
/** 訂閱橋接共用的環境變數名（litellm-config.yaml 的 api_key: os.environ/BRIDGE_TOKEN）。 */
export const BRIDGE_ENV_NAME = "BRIDGE_TOKEN";

/** summarizeProviderKeys 需要的金鑰盤點欄位（getKeyInventory 回傳值的子集）。 */
export type InventoryLike = {
  configError: string | null;
  gatewayError: string | null;
  keys: { envName: string; kind: string; tail: string | null; deployments: { modelName: string; deploymentId: string | null }[] }[];
};

/** 閘道不可用時 kind 會被誤判成 provider，所以橋接也用變數名與模型名認。 */
function isBridgeRow(k: InventoryLike["keys"][number]): boolean {
  if (k.kind === "bridge" || k.envName === BRIDGE_ENV_NAME) return true;
  return k.deployments.length > 0 && k.deployments.every((d) => d.modelName.startsWith("sub-"));
}

/** 供應商金鑰的摘要。閘道回報錯誤時歸類不可信，一律丟錯，讓那一步變成「無法確認」。 */
export function summarizeProviderKeys(inv: InventoryLike) {
  if (inv.configError) throw new Error(`讀不到閘道設定：${inv.configError}`);
  if (inv.gatewayError) throw new Error(`閘道暫時沒回應，無法分辨橋接與供應商金鑰：${inv.gatewayError}`);
  const rows = inv.keys.filter((k) => !isBridgeRow(k));
  // 尾碼表是主機端排程寫的。一把都對不到＝表不存在或還沒寫，不能當成「全是 placeholder」。
  if (rows.length > 0 && rows.every((k) => k.tail === null)) {
    throw new Error("讀不到金鑰尾碼表（主機端排程還沒寫過）");
  }
  const real = rows.filter((k) => k.tail !== null && k.tail !== "" && k.tail !== PLACEHOLDER_TAIL);
  // 閘道上真的載入、而且金鑰是真的的第一個模型。排除訂閱通道與萬用部署。
  const model =
    real
      .flatMap((k) => k.deployments)
      .find((d) => d.deploymentId && !d.modelName.startsWith("sub-") && !d.modelName.includes("*"))?.modelName ?? null;
  return { realCount: real.length, totalCount: rows.length, model };
}

/**
 * macOS、Linux（含 Windows 的 Git Bash）用的指令。
 * 內容刻意用純英文：Git Bash 把含中文的指令列轉給 curl.exe 時編碼會壞掉，閘道會回 400。
 */
export function buildCurl(gatewayUrl: string, model: string): string {
  return (
    `curl -s ${gatewayUrl.replace(/\/+$/, "")}/v1/chat/completions ` +
    `-H "Authorization: Bearer sk-你的金鑰" ` +
    `-H "Content-Type: application/json" ` +
    `-d '{"model":"${model}","messages":[{"role":"user","content":"Introduce yourself in one sentence, in Traditional Chinese."}]}'`
  );
}

/**
 * Windows PowerShell（5.1 與 7 都可以）用的指令，整段貼上會直接印出回答。
 * 不能照搬 curl：PowerShell 的 curl 是 Invoke-WebRequest 的別名，不認得 -H。
 * 用 UTF-8 位元組送出、存成暫存檔再用 UTF-8 讀回：5.1 預設的編碼會讓中文變亂碼。
 */
export function buildPowerShell(gatewayUrl: string, model: string): string {
  return [
    `$body = '{"model":"${model}","messages":[{"role":"user","content":"用一句話自我介紹"}]}'`,
    `$f = New-TemporaryFile`,
    `Invoke-RestMethod -Uri "${gatewayUrl.replace(/\/+$/, "")}/v1/chat/completions" -Method Post -Headers @{ Authorization = "Bearer sk-你的金鑰" } -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) -OutFile $f`,
    `(Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json).choices[0].message.content`,
    `Remove-Item $f`,
  ].join("\n");
}

const UNKNOWN_NOTE = "現在查不到這一步的狀態（資料庫或閘道暫時沒回應），這不代表沒做。稍後重新整理再看一次。";
const SETUP_COMMAND = "docker compose -f docker-compose.setup.yml run --rm setup";

export type OnboardingContext = {
  /** 閘道對外網址；沒設定傳 null，不放任何假的網址。 */
  gatewayUrl: string | null;
  /** 裝在自己電腦上的版本：加金鑰與排程的做法不同。 */
  local?: boolean;
  /** 從說明頁點回來看：做完了也照樣列出。 */
  force?: boolean;
};

/**
 * 回 null 代表整塊不顯示：沒有任何一步是「明確還沒做」。
 * 只有查不到的步驟時也不顯示，否則閘道重啟一下，已經設定好的人就會看到新手清單。
 */
export function buildOnboarding(sig: OnboardingSignals, ctx: OnboardingContext): Onboarding | null {
  const local = ctx.local === true;
  const { providerKeys: pk, appCount: ac, successCalls: sc, fxAgeHours: fx, subscriptionCount: subs } = sig;
  const pick = (done: boolean | null, yes: string, no: string) => (done === null ? UNKNOWN_NOTE : done ? yes : no);

  const hasKey = pk.ok ? pk.value.realCount > 0 : null;
  const hasApp = ac.ok ? ac.value > 0 : null;
  const hasCall = sc.ok ? sc.value > 0 : null;
  const fresh = fx.ok ? fx.value !== null && fx.value <= FX_FRESH_HOURS : null;
  const hasSub = subs.ok ? subs.value > 0 : null;
  const model = (pk.ok && pk.value.model) || FALLBACK_MODEL;
  const neverRan = fx.ok && fx.value === null;

  const steps: OnboardingStep[] = [
    {
      id: "key",
      done: hasKey,
      optional: false,
      title: "放入 AI 供應商的金鑰",
      desc: "閘道要拿你向 Google、Groq 等供應商申請的金鑰，才能替你的軟體呼叫 AI。沒有它，後面都不會成功。",
      note: pick(
        hasKey,
        `已放入 ${pk.ok ? pk.value.realCount : 0} 把。`,
        local
          ? "你是裝在自己電腦上，不能在網頁上加金鑰。打開終端機（Windows 用 PowerShell），切到放這個專案的資料夾，依序執行下面兩行；第一行會出現選單，選「新增 AI 金鑰」。"
          : "到「金鑰與模型」頁，按右上角的「新增供應商金鑰」貼上金鑰。大約一分鐘後生效。"
      ),
      link: { href: local ? "/keys#local-keys" : "/keys", label: local ? "看完整步驟" : "去新增供應商金鑰" },
      commands: local
        ? [
            { label: null, command: SETUP_COMMAND },
            { label: null, command: "docker compose up -d" },
          ]
        : [],
    },
    {
      id: "app",
      done: hasApp,
      optional: false,
      title: "新增第一個軟體，拿到金鑰",
      desc: "每個軟體一把金鑰，之後才分得出誰花了多少錢。",
      note: pick(hasApp, `已有 ${ac.ok ? ac.value : 0} 個軟體。`, "金鑰只顯示一次，先複製起來再關掉視窗。"),
      link: { href: "/apps?new=1", label: "新增軟體" },
      commands: [],
    },
    {
      id: "call",
      done: hasCall,
      optional: false,
      title: "用金鑰成功呼叫一次",
      desc: "有收到回答，才代表金鑰、閘道、供應商整條路是通的。",
      note: pick(
        hasCall,
        `已收到 ${sc.ok ? sc.value : 0} 筆成功的呼叫。`,
        ctx.gatewayUrl
          ? "把金鑰和閘道網址填進你的軟體，讓它問一句話。想先試試看，就把下面的「sk-你的金鑰」換成上一步的金鑰，貼到電腦上執行。做完按「重新檢查」。"
          : "把金鑰和閘道網址填進你的軟體，讓它問一句話，再按「重新檢查」。閘道網址還沒設定：在 .env 的 PUBLIC_GATEWAY_URL 填上網址並重建儀表板，這裡就會出現可以直接貼上的測試指令。"
      ),
      link: { href: "/usage/requests", label: "看請求紀錄" },
      commands: ctx.gatewayUrl
        ? [
            { label: "Windows（PowerShell）：", command: buildPowerShell(ctx.gatewayUrl, model) },
            { label: "Mac、Linux：", command: buildCurl(ctx.gatewayUrl, model) },
          ]
        : [],
    },
    {
      id: "schedule",
      done: fresh,
      optional: false,
      title: "確認自動更新有在跑",
      desc: "系統會定時更新匯率、檢查預算。沒在跑的話，台幣金額會越來越舊，超過預算也不會通知你。",
      note: pick(
        fresh,
        "最近 26 小時內有更新。",
        local
          ? (neverRan
              ? "還沒有更新過。剛啟動的話等幾分鐘再重新整理。超過 10 分鐘還是一樣，"
              : "超過 26 小時沒有更新。裝在自己電腦上時，電腦開機而且 Docker Desktop 開著才會更新。都開著還是一樣，") +
              "執行下面第一行，確認 scheduler 有在跑，再用第二行看原因。"
          : (neverRan
              ? "還沒有更新過。剛裝好的話，等下一個整點過後再重新整理。過了整點還是一樣，"
              : "超過 26 小時沒有更新。") + "到主機照 INSTALL.md 第 7 節設定排程，或重新執行一次安裝腳本。"
      ),
      link: { href: "/manual#jobs", label: "看有哪些定時工作" },
      commands: local
        ? [
            { label: null, command: "docker compose ps" },
            { label: null, command: "docker compose logs --tail 50 scheduler" },
          ]
        : [],
    },
    {
      id: "subscription",
      done: hasSub,
      optional: true,
      title: "登記你付月費的 AI 訂閱",
      desc: "有付 ChatGPT、Claude 這類月費才需要。登記之後，月費會一起算進總花費。",
      note: pick(hasSub, `已登記 ${subs.ok ? subs.value : 0} 個。`, ""),
      link: { href: "/subscriptions", label: "去登記訂閱" },
      commands: [],
    },
  ];

  const current = steps.find((s) => s.done === false)?.id ?? null;
  if (current === null && !ctx.force) return null;
  return {
    steps,
    doneCount: steps.filter((s) => s.done === true).length,
    remaining: steps.filter((s) => !s.optional && s.done !== true).length,
    current,
  };
}
